import 'server-only';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { RATE_LIMITS, rateLimitIp, throttle } from '@/server/auth/rate-limit';
import { getDb } from '@/server/db/client';
import { clients, mediaAssets, postMedia, posts } from '@/server/db/schema';
import { NotFoundError, RateLimitedError } from '@/server/lib/errors';
import { displayTimezone } from '@/server/modules/clients/queries';
import {
  clientInitial,
  getShellBranding,
  resolvePrimaryColor,
} from '@/server/modules/shell/queries';
import type {
  MagicLinkBatchItem,
  MagicLinkBrand,
  MagicLinkMedia,
  MagicLinkPageView,
} from '@/shared/approvals-view';
import {
  ApprovalLinkAccess,
  ApprovalLinkScope,
  MediaProcessingStatus,
  PostStatus,
  PostType,
} from '@/shared/enums';
import { accessComments } from '@/shared/rules/approval-roles';
import {
  APPROVAL_MESSAGES,
  captionExcerpt,
  MAGIC_LINK_REASONS,
  magicLinkUnavailableReason,
} from '@/shared/rules/approvals';
import { formatDateTimeIn } from '@/shared/rules/datetime';
import { isImageMime, isVideoMime } from '@/shared/rules/media';
import { deliveryOfVersion } from '@/shared/rules/video-review';
import { visibleComments, whatChangedOf } from './comments-view';
import { consumeLinkUse } from './links';
import { approvalLogoUrl, approvalMediaUrl, approvalVideoUrl } from './media';
import { approvalPeopleOf, currentLinkAccess, reviewerCommentCounts } from './people';
import { type ApprovalLinkRow, findLinkByToken, findPendingApproval } from './records';
import { clientRounds, mediaOfDeliveries, revisionStates } from './rounds';

/**
 * Telas do link mágico, sem login (`MagicLinkController::show`/`batch`):
 *
 * 1. limite de 10 requisições por hora por IP, com chave própria das rotas
 *    `/aprovar/*` (no Laravel a chave somava login, senha e convite,
 *    APROVACAO-282); estourado → a tela "Muitas tentativas" falando em até
 *    uma hora (APROVACAO-322). As três "rotas" do Laravel contam juntas: a
 *    abertura da tela do post, a do lote e a decisão;
 * 2. o link pelo SHA-256 do token, **antes** de qualquer sessão: quem
 *    estiver logado (até de outro cliente) vê a mesma tela que o visitante
 *    (no Laravel recebia 404, APROVACAO-281); token inexistente → 404;
 * 3. link indisponível → a tela "Link indisponível" com o motivo (200), sem
 *    contar uso; só depois o post sumido ou o link de lote aberto como post
 *    → 404 (APROVACAO-117, APROVACAO-281);
 * 4. a abertura válida conta um uso, numa instrução só (APROVACAO-033,
 *    APROVACAO-304); a decisão conta outro, e a tela decidida aparece sem
 *    outra requisição (no Laravel abrir + decidir gastava 3 usos e 3 das 10
 *    requisições da hora, APROVACAO-190, APROVACAO-282).
 *
 * Toda consulta filtra pelo cliente do link (o `restrictToClient` do
 * Laravel, Adaptações para a VPS, item 6): nada de outro cliente aparece.
 */

export interface OpenOptions {
  ip: string;
  now?: Date;
}

async function brandOf(
  link: Pick<ApprovalLinkRow, 'ulid' | 'clientId'>,
  now: Date,
): Promise<MagicLinkBrand & { timeZone: string }> {
  const branding = await getShellBranding();
  const [client] = await getDb()
    .select({
      name: clients.name,
      brandColors: clients.brandColors,
      logoPath: clients.logoPath,
      timezone: clients.timezone,
      deletedAt: clients.deletedAt,
    })
    .from(clients)
    .where(eq(clients.id, link.clientId))
    .limit(1);
  if (client === undefined || client.deletedAt !== null) {
    throw new NotFoundError();
  }
  const colors = client.brandColors as { primary?: unknown } | null;
  return {
    clientName: client.name,
    initial: clientInitial(client.name),
    primaryColor: resolvePrimaryColor(colors?.primary, branding.primaryColor),
    logoUrl: client.logoPath ? approvalLogoUrl(link.ulid, now) : null,
    agencyName: branding.name,
    timeZone: displayTimezone(client.timezone),
  };
}

/**
 * Uma requisição às rotas do link (abrir a tela do post, a do lote ou
 * decidir): 10 por hora por IP. Estourado → `RateLimitedError` com o texto
 * do link ("até uma hora").
 */
export async function throttleMagicLink(ip: string): Promise<void> {
  try {
    await throttle(RATE_LIMITS.magicLink, rateLimitIp(ip));
  } catch (error) {
    if (error instanceof RateLimitedError) {
      throw new RateLimitedError(error.retryAfterSeconds, APPROVAL_MESSAGES.tooManyRequests);
    }
    throw error;
  }
}

async function throttled(ip: string): Promise<MagicLinkPageView | null> {
  try {
    await throttleMagicLink(ip);
    return null;
  } catch (error) {
    if (error instanceof RateLimitedError) {
      return { kind: 'throttled', brand: null, message: error.message };
    }
    throw error;
  }
}

interface LinkMediaRow {
  postId: number;
  ulid: string;
  mimeType: string | null;
  altText: string | null;
  localThumbPath: string | null;
  localPreviewPath: string | null;
  /** Só para saber se há arquivo a tocar (o vídeo vai pela variante `v`); nunca sai do servidor. */
  hasOriginal: boolean;
  durationMs: number | null;
  processingStatus: string;
}

/**
 * As mídias (não excluídas, na ordem) de vários posts numa consulta só — no
 * lote, antes, era uma consulta por post (B-11; o Laravel carregava tudo com
 * `with()`, MagicLinkController.php:141).
 */
async function mediaRowsOfPosts(postIds: readonly number[]): Promise<Map<number, LinkMediaRow[]>> {
  const map = new Map<number, LinkMediaRow[]>();
  if (postIds.length === 0) {
    return map;
  }
  const rows = await getDb()
    .select({
      postId: postMedia.postId,
      ulid: mediaAssets.ulid,
      mimeType: mediaAssets.mimeType,
      altText: postMedia.altText,
      localThumbPath: mediaAssets.localThumbPath,
      localPreviewPath: mediaAssets.localPreviewPath,
      hasOriginal: sql<boolean>`${mediaAssets.localPath} is not null`,
      durationMs: mediaAssets.durationMs,
      processingStatus: mediaAssets.processingStatus,
    })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(and(inArray(postMedia.postId, [...postIds]), isNull(mediaAssets.deletedAt)))
    .orderBy(asc(postMedia.postId), asc(postMedia.position), asc(postMedia.id));
  for (const row of rows) {
    const list = map.get(row.postId) ?? [];
    list.push(row);
    map.set(row.postId, list);
  }
  return map;
}

/**
 * Uma mídia da tela do link, com as URLs assinadas só das variantes que a
 * rota serve (`resolveApprovalMedia`: o derivado, senão o original só de
 * imagem). Vídeo sem quadro de capa (processando ou com falha) recebe `null`
 * e o texto da reserva, como a fila e a biblioteca — antes a URL era
 * assinada e a rota respondia 404: imagem quebrada na tira do carrossel e na
 * capa do lote (B-12, TELAS-429, MIDIA-244).
 */
function toLinkMedia(
  linkUlid: string,
  row: LinkMediaRow,
  index: number,
  now: Date,
): MagicLinkMedia {
  const image = isImageMime(row.mimeType);
  const thumbUrl =
    row.localThumbPath !== null || image
      ? approvalMediaUrl(linkUlid, row.ulid, 'miniatura', now)
      : null;
  const previewUrl =
    row.localPreviewPath !== null || image
      ? approvalMediaUrl(linkUlid, row.ulid, 'preview', now)
      : null;
  const video = isVideoMime(row.mimeType);
  return {
    key: `m${index}`,
    ulid: row.ulid,
    // Revisão de vídeo (V-D11): o player toca o arquivo pela variante `v` (com `Range`).
    videoUrl: video && row.hasOriginal ? approvalVideoUrl(linkUlid, row.ulid, now) : null,
    durationMs: video ? row.durationMs : null,
    previewUrl,
    thumbUrl,
    altText: row.altText ?? '',
    isVideo: video,
    placeholder:
      thumbUrl !== null && previewUrl !== null
        ? null
        : row.processingStatus === MediaProcessingStatus.Pending
          ? 'Processando…'
          : 'Sem miniatura',
  };
}

/** `/aprovar/[token]`: a tela do post. */
export async function openMagicLinkPost(
  token: string,
  options: OpenOptions,
): Promise<MagicLinkPageView> {
  const now = options.now ?? new Date();
  const limited = await throttled(options.ip);
  if (limited !== null) {
    return limited;
  }
  const link = await findLinkByToken(token);
  if (link === null) {
    throw new NotFoundError();
  }
  const db = getDb();
  const [post] =
    link.postId === null
      ? []
      : await db
          .select()
          .from(posts)
          .where(
            and(
              eq(posts.id, link.postId),
              eq(posts.clientId, link.clientId),
              isNull(posts.deletedAt),
            ),
          )
          .limit(1);
  const reason = magicLinkUnavailableReason(link, post?.currentVersion ?? null, now);
  if (reason !== null) {
    const brand = await brandOf(link, now);
    return { kind: 'unavailable', brand, reason: MAGIC_LINK_REASONS[reason] };
  }
  if (post === undefined) {
    throw new NotFoundError();
  }
  const brand = await brandOf(link, now);
  if (!(await consumeLinkUse(db, link.id, now))) {
    return { kind: 'unavailable', brand, reason: MAGIC_LINK_REASONS.exhausted };
  }
  const pending = await findPendingApproval(post.id, post.currentVersion, db);
  // O acesso de agora (A-D6): o do link, limitado pelo papel atual do destinatário.
  const { people } = await approvalPeopleOf(link.clientId, db);
  const access = currentLinkAccess(link, people);
  const reviewerComments =
    access === ApprovalLinkAccess.Decide
      ? ((await reviewerCommentCounts(db, [post], new Map([[link.clientId, people]]))).get(
          post.id,
        ) ?? 0)
      : null;
  // Revisão de vídeo (frente V): entregas, rodadas e a conversa com tempo e entrega.
  const revision = (await revisionStates(db, [post])).get(post.id);
  const deliveries = revision?.deliveries ?? [];
  const deliveryMedia = await mediaOfDeliveries(db, post, deliveries);
  return {
    kind: 'post',
    brand,
    postUlid: post.ulid,
    caption: post.caption !== null && post.caption.trim() !== '' ? post.caption : 'Sem legenda.',
    scheduledLabel:
      post.scheduledAt === null ? 'a combinar' : formatDateTimeIn(post.scheduledAt, brand.timeZone),
    typeLabel: PostType.label(post.type),
    media: ((await mediaRowsOfPosts([post.id])).get(post.id) ?? []).map((row, index) =>
      toLinkMedia(link.ulid, row, index, now),
    ),
    pending:
      pending === null
        ? null
        : {
            dueLabel:
              pending.dueAt === null ? null : formatDateTimeIn(pending.dueAt, brand.timeZone),
          },
    statusLabel: PostStatus.label(post.status),
    recipientName: link.recipientName,
    comments: await visibleComments(db, post.id, brand.timeZone, {
      deliveries,
      mediaByVersion: deliveryMedia.byVersion,
      currentVersion: post.currentVersion,
    }),
    access,
    reviewerComments,
    canComment: accessComments(access) && pending !== null,
    needsName: link.recipientName === null,
    deliveryLabel: deliveryOfVersion(deliveries, post.currentVersion)?.label ?? null,
    rounds: clientRounds(revision?.rounds ?? null, access === ApprovalLinkAccess.Decide),
    whatChanged: await whatChangedOf(db, post, deliveries),
  };
}

/**
 * `/aprovar/lote/[token]`: os posts aguardando o cliente do link, por data
 * (sem data primeiro, a ordem do MySQL, APROVACAO-295). Diferença do
 * Laravel: só link de lote abre esta tela — o link pessoal de um post aberto
 * como lote mostrava **todos** os posts pendentes do cliente a quem só
 * deveria ver um (APROVACAO-191); aqui é 404.
 */
export async function openMagicLinkBatch(
  token: string,
  options: OpenOptions,
): Promise<MagicLinkPageView> {
  const now = options.now ?? new Date();
  const limited = await throttled(options.ip);
  if (limited !== null) {
    return limited;
  }
  const link = await findLinkByToken(token);
  if (link === null || link.scope !== ApprovalLinkScope.Batch || link.postId !== null) {
    throw new NotFoundError();
  }
  const reason = magicLinkUnavailableReason(link, null, now);
  const brand = await brandOf(link, now);
  if (reason !== null) {
    return { kind: 'unavailable', brand, reason: MAGIC_LINK_REASONS[reason] };
  }
  const db = getDb();
  if (!(await consumeLinkUse(db, link.id, now))) {
    return { kind: 'unavailable', brand, reason: MAGIC_LINK_REASONS.exhausted };
  }
  const { people } = await approvalPeopleOf(link.clientId, db);
  const access = currentLinkAccess(link, people);
  return {
    kind: 'batch',
    brand,
    posts: await batchPosts(
      link,
      brand.timeZone,
      now,
      access === ApprovalLinkAccess.Decide ? people : null,
      access === ApprovalLinkAccess.Decide,
    ),
    access,
    canComment: accessComments(access),
    needsName: link.recipientName === null,
  };
}

async function batchPosts(
  link: ApprovalLinkRow,
  timeZone: string,
  now: Date,
  /** Pessoas do cliente, só quando o link decide (conta os comentários de revisores). */
  people: Awaited<ReturnType<typeof approvalPeopleOf>>['people'] | null,
  decides: boolean,
): Promise<MagicLinkBatchItem[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.clientId, link.clientId),
        eq(posts.status, PostStatus.AwaitingClient),
        isNull(posts.deletedAt),
      ),
    )
    .orderBy(sql`${posts.scheduledAt} asc nulls first`, asc(posts.id));
  const media = await mediaRowsOfPosts(rows.map((post) => post.id));
  const reviewerComments =
    people === null
      ? null
      : await reviewerCommentCounts(db, rows, new Map([[link.clientId, people]]));
  const revisions = await revisionStates(db, rows);
  return rows.map((post) => {
    const revision = revisions.get(post.id);
    const list = media.get(post.id) ?? [];
    const first = list[0];
    return {
      postUlid: post.ulid,
      version: post.currentVersion,
      captionExcerpt: captionExcerpt(post.caption, 280),
      metaLabel: `${PostType.label(post.type)} · ${
        post.scheduledAt === null ? 'data a combinar' : formatDateTimeIn(post.scheduledAt, timeZone)
      }`,
      // O cartão do lote mostra só a capa: só ela ganha URL assinada.
      cover: first === undefined ? null : toLinkMedia(link.ulid, first, 0, now),
      mediaCount: list.length,
      reviewerComments: reviewerComments === null ? null : (reviewerComments.get(post.id) ?? 0),
      deliveryLabel:
        deliveryOfVersion(revision?.deliveries ?? [], post.currentVersion)?.label ?? null,
      rounds: clientRounds(revision?.rounds ?? null, decides),
    };
  });
}
