import 'server-only';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbOrTx } from '@/server/db/client';
import { comments, MorphType, mediaAssets, users } from '@/server/db/schema';
import type {
  MagicLinkComment,
  ReviewCommentFields,
  ReviewDelivery,
  ReviewMedia,
  WhatChangedView,
} from '@/shared/approvals-view';
import { UserType } from '@/shared/enums';
import { formatDateTimeIn } from '@/shared/rules/datetime';
import { isVideoMime } from '@/shared/rules/media';
import {
  type Delivery,
  deliveryOfVersion,
  deliveryOptionLabel,
  formatTimecode,
  latestDelivery,
  VIDEO_REVIEW_MESSAGES,
} from '@/shared/rules/video-review';
import { type DeliveryMediaItem, mediaOfDeliveries, revisionStateOfPost } from './rounds';

/**
 * Conversa do post como o cliente a vê: **só os comentários não internos**
 * (APROVACAO-056, APROVACAO-103), do mais novo para o mais antigo (a ordem
 * efetiva do Laravel, APROVACAO-060), com o autor ("Convidado" sem usuário
 * nem nome, APROVACAO-057) e a data no fuso do cliente. Usada pelo link
 * mágico (e pelo portal no passo D2): o filtro é da consulta, não da tela.
 *
 * Revisão de vídeo (ESPEC-FASE-5, frente V): cada comentário leva o ULID, a marca de tempo, a
 * mídia comentada, a entrega (V1, V2…) e se a agência marcou como feito.
 */

const commentMedia = alias(mediaAssets, 'comment_media');

/** "Vídeo 1", "Foto 2": a posição da mídia no post (abas do carrossel, V.5). */
export function reviewMediaLabel(mimeType: string | null, index: number): string {
  return `${isVideoMime(mimeType) ? 'Vídeo' : 'Foto'} ${index + 1}`;
}

/** As mídias de uma entrega no formato do player, com as URLs que a tela pode abrir. */
export function reviewMediaFrom(
  items: readonly DeliveryMediaItem[],
  urls: {
    video: (assetUlid: string) => string;
    preview: (assetUlid: string) => string;
  },
): ReviewMedia[] {
  return items.map(({ asset, altText }, index) => {
    const video = isVideoMime(asset.mimeType);
    const processing = asset.processingStatus === 'pending';
    return {
      key: asset.ulid,
      kind: video ? 'video' : 'image',
      label: reviewMediaLabel(asset.mimeType, index),
      videoUrl: video && asset.localPath !== null ? urls.video(asset.ulid) : null,
      posterUrl:
        asset.localPreviewPath !== null || (!video && asset.localPath !== null)
          ? urls.preview(asset.ulid)
          : null,
      alt: altText?.trim() || asset.filename,
      durationMs: asset.durationMs,
      processing,
    };
  });
}

/**
 * O seletor "Entrega: V3 (atual) / V2 / V1" (V-D15) com as mídias de cada uma: a versão atual
 * primeiro (mídia de `post_media`), depois as entregas anteriores, da mais nova para a mais antiga
 * (mídia da foto da versão). A versão atual que ainda não foi enviada leva `currentUnsentLabel`.
 */
export function reviewDeliveriesView(
  post: { currentVersion: number },
  deliveries: readonly Delivery[],
  media: {
    current: readonly DeliveryMediaItem[];
    byVersion: ReadonlyMap<number, readonly DeliveryMediaItem[]>;
  },
  urls: { video: (assetUlid: string) => string; preview: (assetUlid: string) => string },
  currentUnsentLabel: string,
): ReviewDelivery[] {
  const current = deliveryOfVersion(deliveries, post.currentVersion);
  const list: ReviewDelivery[] = [
    {
      key: 'atual',
      number: current?.number ?? null,
      label:
        current === null ? currentUnsentLabel : deliveryOptionLabel(current, post.currentVersion),
      media: reviewMediaFrom(media.current, urls),
    },
  ];
  for (const delivery of [...deliveries].reverse()) {
    if (delivery.postVersion === post.currentVersion) {
      continue;
    }
    list.push({
      key: `v${delivery.number}`,
      number: delivery.number,
      label: delivery.label,
      media: reviewMediaFrom(media.byVersion.get(delivery.postVersion) ?? [], urls),
    });
  }
  return list;
}

/** Linha do comentário com o que a revisão de vídeo precisa. */
export interface ReviewCommentRow {
  ulid: string | null;
  timecodeMs: number | null;
  mediaAssetId: number | null;
  mediaUlid: string | null;
  mediaMime: string | null;
  mediaDeletedAt: Date | null;
  postVersion: number | null;
  resolvedAt: Date | null;
}

/**
 * Os campos da revisão de um comentário: a entrega pela `post_version` (V-D3) e o rótulo da
 * mídia ("Vídeo 1") pela posição dela na entrega do comentário (ou na versão atual).
 */
export function reviewCommentFields(
  row: ReviewCommentRow,
  context: {
    deliveries: readonly Delivery[];
    mediaByVersion: ReadonlyMap<number, readonly DeliveryMediaItem[]>;
    currentVersion: number;
  },
): ReviewCommentFields {
  const delivery = deliveryOfVersion(context.deliveries, row.postVersion);
  const removed =
    row.timecodeMs !== null &&
    (row.mediaAssetId === null || row.mediaUlid === null || row.mediaDeletedAt !== null);
  let mediaLabel: string | null = null;
  if (row.mediaAssetId !== null && !removed) {
    // A entrega do comentário, depois a versão atual, depois as outras entregas (o vídeo da V1
    // comentado na V2).
    const lists = [
      context.mediaByVersion.get(row.postVersion ?? -1),
      context.mediaByVersion.get(context.currentVersion),
      ...context.mediaByVersion.values(),
    ];
    for (const list of lists) {
      const index = list?.findIndex((item) => item.asset.id === row.mediaAssetId) ?? -1;
      const item = index >= 0 ? list?.[index] : undefined;
      if (item !== undefined) {
        mediaLabel = reviewMediaLabel(item.asset.mimeType, index);
        break;
      }
    }
    if (mediaLabel === null && row.mediaMime !== null) {
      mediaLabel = isVideoMime(row.mediaMime) ? 'Vídeo' : 'Foto';
    }
  }
  return {
    ulid: row.ulid,
    timecodeMs: row.timecodeMs,
    timecodeLabel: row.timecodeMs === null ? null : formatTimecode(row.timecodeMs),
    mediaKey: removed ? null : row.mediaUlid,
    mediaRemoved: removed,
    mediaLabel,
    deliveryNumber: delivery?.number ?? null,
    deliveryLabel: delivery?.label ?? null,
    done: row.resolvedAt !== null,
  };
}

/** Colunas da revisão para juntar na consulta dos comentários. */
export const reviewCommentColumns = {
  ulid: comments.ulid,
  timecodeMs: comments.timecodeMs,
  mediaAssetId: comments.mediaAssetId,
  mediaUlid: commentMedia.ulid,
  mediaMime: commentMedia.mimeType,
  mediaDeletedAt: commentMedia.deletedAt,
  postVersion: comments.postVersion,
  resolvedAt: comments.resolvedAt,
} as const;

export { commentMedia };

/** Contexto vazio (post sem entrega e sem mídia conhecida): só os campos que não dependem dela. */
const EMPTY_CONTEXT = {
  deliveries: [] as Delivery[],
  mediaByVersion: new Map<number, DeliveryMediaItem[]>(),
  currentVersion: 0,
};

export async function visibleComments(
  db: DbOrTx,
  postId: number,
  timeZone: string,
  review: {
    deliveries: readonly Delivery[];
    mediaByVersion: ReadonlyMap<number, readonly DeliveryMediaItem[]>;
    currentVersion: number;
  } = EMPTY_CONTEXT,
): Promise<MagicLinkComment[]> {
  const rows = await db
    .select({
      body: comments.body,
      guestName: comments.guestName,
      userName: users.name,
      createdAt: comments.createdAt,
      ...reviewCommentColumns,
    })
    .from(comments)
    .leftJoin(users, eq(users.id, comments.userId))
    .leftJoin(commentMedia, eq(commentMedia.id, comments.mediaAssetId))
    .where(
      and(
        eq(comments.commentableType, MorphType.Post),
        eq(comments.commentableId, postId),
        eq(comments.isInternal, false),
        isNull(comments.deletedAt),
      ),
    )
    .orderBy(desc(comments.createdAt), desc(comments.id));
  return rows.map((row, index) => ({
    key: `c${index}`,
    authorName: row.userName ?? row.guestName ?? 'Convidado',
    body: row.body,
    createdAtLabel: formatDateTimeIn(row.createdAt, timeZone),
    ...reviewCommentFields(row, review),
  }));
}

/**
 * "O que mudou na V2" (V-D14): os pedidos **do cliente** (convidado do link ou usuário do
 * cliente, nunca interno) da entrega anterior que a agência marcou como feitos. Só quando a
 * versão atual é uma entrega posterior à primeira; senão `null`.
 */
export async function whatChangedOf(
  db: DbOrTx,
  post: { id: number; currentVersion: number },
  deliveries: readonly Delivery[],
): Promise<WhatChangedView | null> {
  const latest = latestDelivery(deliveries);
  if (latest === null || latest.postVersion !== post.currentVersion || latest.number < 2) {
    return null;
  }
  const previous = deliveries.find((delivery) => delivery.number === latest.number - 1);
  if (previous === undefined) {
    return null;
  }
  const rows = await db
    .select({
      ulid: comments.ulid,
      body: comments.body,
      timecodeMs: comments.timecodeMs,
      resolvedAt: comments.resolvedAt,
      userType: users.type,
    })
    .from(comments)
    .leftJoin(users, eq(users.id, comments.userId))
    .where(
      and(
        eq(comments.commentableType, MorphType.Post),
        eq(comments.commentableId, post.id),
        eq(comments.isInternal, false),
        isNull(comments.deletedAt),
        eq(comments.postVersion, previous.postVersion),
      ),
    )
    .orderBy(comments.createdAt, comments.id);
  const items = rows
    .filter(
      (row) =>
        row.ulid !== null &&
        row.resolvedAt !== null &&
        (row.userType === null || row.userType === UserType.Client),
    )
    .map((row, index) => ({
      key: row.ulid ?? `w${index}`,
      body: row.body,
      timecodeLabel: row.timecodeMs === null ? null : formatTimecode(row.timecodeMs),
    }));
  if (items.length === 0) {
    return null;
  }
  return { title: VIDEO_REVIEW_MESSAGES.whatChangedTitle(latest.label), items };
}

/** A conversa do post como o cliente a vê, com as entregas e as mídias de cada uma. */
export async function clientConversation(
  db: DbOrTx,
  post: { id: number; clientId: number; currentVersion: number },
  timeZone: string,
): Promise<MagicLinkComment[]> {
  const state = await revisionStateOfPost(db, post);
  const media = await mediaOfDeliveries(db, post, state.deliveries);
  return visibleComments(db, post.id, timeZone, {
    deliveries: state.deliveries,
    mediaByVersion: media.byVersion,
    currentVersion: post.currentVersion,
  });
}
