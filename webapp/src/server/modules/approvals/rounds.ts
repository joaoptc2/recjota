import 'server-only';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import {
  approvals,
  clientSettings,
  contracts,
  mediaAssets,
  postMedia,
  posts,
  postVersions,
} from '@/server/db/schema';
import { activeCommercialTermsOfClients } from '@/server/modules/commercial/billing';
import type { ClientRoundsView } from '@/shared/approvals-view';
import { DocumentSequenceScope } from '@/shared/enums';
import { formatDocumentNumber } from '@/shared/rules/document-number';
import { isVideoMime } from '@/shared/rules/media';
import {
  chooseRevisionLimit,
  clientExtraWarning,
  clientRoundsText,
  type Delivery,
  deliveryLabels,
  NO_REVISION_LIMIT,
  type RevisionLimit,
  type RevisionRoundsSummary,
  revisionRounds,
} from '@/shared/rules/video-review';

/**
 * Leituras da revisão de vídeo (ESPEC-FASE-5, frente V; trilha V): entregas V1/V2/V3 calculadas
 * dos pedidos (V-D3), limite de rodadas lido na hora (V-D6), contagem das rodadas (V-D5) e as
 * mídias de cada entrega (a foto da versão em `post_versions.snapshot`). Tudo em lote: as telas
 * de lista (fila, portal) chamam uma vez para todos os posts, sem N+1.
 */

export type ApprovalRoundRow = Pick<
  typeof approvals.$inferSelect,
  'id' | 'postId' | 'postVersion' | 'status' | 'roundExcludedAt' | 'roundExcludedReason'
>;

/** Os pedidos de vários posts, em ordem de id (o mais antigo primeiro). */
export async function approvalRowsOfPosts(
  db: DbOrTx,
  postIds: readonly number[],
): Promise<Map<number, ApprovalRoundRow[]>> {
  const map = new Map<number, ApprovalRoundRow[]>();
  if (postIds.length === 0) {
    return map;
  }
  const rows = await db
    .select({
      id: approvals.id,
      postId: approvals.postId,
      postVersion: approvals.postVersion,
      status: approvals.status,
      roundExcludedAt: approvals.roundExcludedAt,
      roundExcludedReason: approvals.roundExcludedReason,
    })
    .from(approvals)
    .where(inArray(approvals.postId, [...new Set(postIds)]))
    .orderBy(asc(approvals.postId), asc(approvals.id));
  for (const row of rows) {
    const list = map.get(row.postId) ?? [];
    list.push(row);
    map.set(row.postId, list);
  }
  return map;
}

/** As entregas de um post a partir dos pedidos dele (`deliveryLabels`). */
export function deliveriesFromRows(
  rows: readonly ApprovalRoundRow[],
  currentVersion: number,
): Delivery[] {
  return deliveryLabels(
    rows.map((row) => ({
      postVersion: row.postVersion,
      status: row.status,
      order: row.id,
      roundExcludedAt: row.roundExcludedAt,
      roundExcludedReason: row.roundExcludedReason,
    })),
    currentVersion,
  );
}

/**
 * O limite de rodadas de vários clientes (V-D6): contrato **assinado** com
 * `monthly.revisionRoundsPerPiece` (o mesmo contrato que `activeCommercialTermsOfClients`
 * escolhe: o assinado mais recente; cancelado ou esperando assinatura não vale), senão
 * `client_settings.revision_rounds_limit` (campo da trilha A3), senão sem limite.
 */
export async function revisionLimitsOfClients(
  db: DbOrTx,
  clientIds: readonly number[],
): Promise<Map<number, RevisionLimit>> {
  const ids = [...new Set(clientIds)];
  const result = new Map<number, RevisionLimit>();
  if (ids.length === 0) {
    return result;
  }
  const terms = await activeCommercialTermsOfClients(db, ids);
  const contractUlids = [...terms.values()].map((entry) => entry.contractUlid);
  const numbers = new Map<string, string | null>();
  if (contractUlids.length > 0) {
    const rows = await db
      .select({ ulid: contracts.ulid, year: contracts.numberYear, seq: contracts.numberSeq })
      .from(contracts)
      .where(inArray(contracts.ulid, contractUlids));
    for (const row of rows) {
      numbers.set(
        row.ulid,
        row.year === null || row.seq === null
          ? null
          : formatDocumentNumber(DocumentSequenceScope.Contract, row.year, row.seq),
      );
    }
  }
  const settings = await db
    .select({ clientId: clientSettings.clientId, rounds: clientSettings.revisionRoundsLimit })
    .from(clientSettings)
    .where(inArray(clientSettings.clientId, ids));
  const clientRounds = new Map(settings.map((row) => [row.clientId, row.rounds]));
  for (const id of ids) {
    const active = terms.get(id);
    result.set(
      id,
      chooseRevisionLimit({
        contract:
          active === undefined
            ? null
            : {
                number: numbers.get(active.contractUlid) ?? null,
                revisionRoundsPerPiece: active.entitlements.revisionRoundsPerPiece,
                extraRoundCents: active.entitlements.extraRoundCents,
              },
        clientRounds: clientRounds.get(id) ?? null,
      }),
    );
  }
  return result;
}

export async function revisionLimitOfClient(db: DbOrTx, clientId: number): Promise<RevisionLimit> {
  return (await revisionLimitsOfClients(db, [clientId])).get(clientId) ?? NO_REVISION_LIMIT;
}

export interface PostRevisionState {
  deliveries: Delivery[];
  rounds: RevisionRoundsSummary;
  rows: ApprovalRoundRow[];
}

/**
 * Entregas e rodadas de vários posts (V-D3, V-D5): duas consultas para os pedidos e o limite,
 * mais as do contrato, qualquer que seja o número de posts.
 */
export async function revisionStates(
  db: DbOrTx,
  postList: ReadonlyArray<{ id: number; clientId: number; currentVersion: number }>,
): Promise<Map<number, PostRevisionState>> {
  const result = new Map<number, PostRevisionState>();
  if (postList.length === 0) {
    return result;
  }
  const [rowsByPost, limits] = await Promise.all([
    approvalRowsOfPosts(
      db,
      postList.map((post) => post.id),
    ),
    revisionLimitsOfClients(
      db,
      postList.map((post) => post.clientId),
    ),
  ]);
  for (const post of postList) {
    const rows = rowsByPost.get(post.id) ?? [];
    result.set(post.id, {
      rows,
      deliveries: deliveriesFromRows(rows, post.currentVersion),
      rounds: revisionRounds(rows, limits.get(post.clientId) ?? NO_REVISION_LIMIT),
    });
  }
  return result;
}

export async function revisionStateOfPost(
  db: DbOrTx,
  post: { id: number; clientId: number; currentVersion: number },
): Promise<PostRevisionState> {
  const state = (await revisionStates(db, [post])).get(post.id);
  if (state === undefined) {
    throw new Error(`post ${post.id} sem estado de revisão`);
  }
  return state;
}

// ---------------------------------------------------------------------------
// Mídias das entregas

interface SnapshotMediaItem {
  mediaAssetId: number;
  position: number;
  altText: string | null;
}

/** As mídias gravadas na foto da versão (`media[].media_asset_id`), em ordem; ilegível = nada. */
export function snapshotMedia(snapshot: unknown): SnapshotMediaItem[] {
  if (snapshot === null || typeof snapshot !== 'object') {
    return [];
  }
  const media = (snapshot as { media?: unknown }).media;
  if (!Array.isArray(media)) {
    return [];
  }
  const items: SnapshotMediaItem[] = [];
  for (const entry of media) {
    if (entry === null || typeof entry !== 'object') {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const id = Number(record.media_asset_id ?? record.mediaAssetId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      continue;
    }
    const position = Number(record.position ?? items.length);
    const alt = record.alt_text ?? record.altText;
    items.push({
      mediaAssetId: id,
      position: Number.isFinite(position) ? position : items.length,
      altText: typeof alt === 'string' ? alt : null,
    });
  }
  return items.sort((a, b) => a.position - b.position);
}

export type DeliveryAsset = typeof mediaAssets.$inferSelect;

export interface DeliveryMediaItem {
  asset: DeliveryAsset;
  altText: string | null;
}

/**
 * As mídias de cada entrega do post (V-D15): a da versão de cada V sai da foto da versão em
 * `post_versions`; a versão atual, de `post_media`. Mídia excluída fica de fora (o comentário diz
 * "vídeo removido do post"). Sem foto da versão (dado importado sem histórico), a entrega fica sem
 * mídia própria e a tela usa a atual quando a versão é a atual.
 */
export async function mediaOfDeliveries(
  db: DbOrTx,
  post: { id: number; currentVersion: number },
  deliveries: readonly Delivery[],
): Promise<{ current: DeliveryMediaItem[]; byVersion: Map<number, DeliveryMediaItem[]> }> {
  const currentRows = await db
    .select({ asset: mediaAssets, altText: postMedia.altText })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(and(eq(postMedia.postId, post.id), isNull(mediaAssets.deletedAt)))
    .orderBy(asc(postMedia.position), asc(postMedia.id));
  const byVersion = new Map<number, DeliveryMediaItem[]>();
  const versions = deliveries
    .map((delivery) => delivery.postVersion)
    .filter((version) => version !== post.currentVersion);
  if (versions.length > 0) {
    const snapshots = await db
      .select({ version: postVersions.version, snapshot: postVersions.snapshot })
      .from(postVersions)
      .where(and(eq(postVersions.postId, post.id), inArray(postVersions.version, versions)));
    const itemsByVersion = new Map(
      snapshots.map((row) => [row.version, snapshotMedia(row.snapshot)]),
    );
    const ids = [...new Set([...itemsByVersion.values()].flat().map((item) => item.mediaAssetId))];
    const assets =
      ids.length === 0
        ? []
        : await db
            .select()
            .from(mediaAssets)
            .where(and(inArray(mediaAssets.id, ids), isNull(mediaAssets.deletedAt)));
    const assetById = new Map(assets.map((asset) => [asset.id, asset]));
    for (const [version, items] of itemsByVersion) {
      const list: DeliveryMediaItem[] = [];
      for (const item of items) {
        const asset = assetById.get(item.mediaAssetId);
        if (asset !== undefined) {
          list.push({ asset, altText: item.altText });
        }
      }
      byVersion.set(version, list);
    }
  }
  byVersion.set(post.currentVersion, currentRows);
  return { current: currentRows, byVersion };
}

/**
 * Ids das mídias que um comentário pode citar (V.4, item 1): as da versão atual e as das versões
 * entregues ao cliente (foto da versão de cada pedido). Uma consulta para `post_media` e outra
 * para as fotos.
 */
export async function reviewableMediaIds(db: DbOrTx, post: { id: number }): Promise<Set<number>> {
  const ids = new Set<number>();
  const current = await db
    .select({ id: postMedia.mediaAssetId })
    .from(postMedia)
    .where(eq(postMedia.postId, post.id));
  for (const row of current) {
    ids.add(row.id);
  }
  const delivered = await db
    .select({ snapshot: postVersions.snapshot })
    .from(postVersions)
    .where(
      and(
        eq(postVersions.postId, post.id),
        sql`exists (select 1 from ${approvals} where ${approvals.postId} = ${postVersions.postId} and ${approvals.postVersion} = ${postVersions.version})`,
      ),
    );
  for (const row of delivered) {
    for (const item of snapshotMedia(row.snapshot)) {
      ids.add(item.mediaAssetId);
    }
  }
  return ids;
}

/**
 * Posts do cliente (não excluídos) em cuja **versão entregue** a mídia aparece (a foto da versão
 * tem a mídia e há pedido daquela versão). Usado pela entrega autenticada da mídia ao usuário do
 * cliente: o portal toca o vídeo da V1 depois que a V2 trocou o arquivo ("Ver vídeo da V1",
 * V-D10). Busca pela contenção do JSON da foto, só entre os posts do cliente da mídia.
 */
export async function postsDeliveringMedia(
  db: DbOrTx,
  asset: { id: number; clientId: number },
  limit = 50,
): Promise<Array<{ clientId: number; status: (typeof posts.$inferSelect)['status'] }>> {
  return db
    .select({ clientId: posts.clientId, status: posts.status })
    .from(postVersions)
    .innerJoin(posts, eq(posts.id, postVersions.postId))
    .where(
      and(
        eq(posts.clientId, asset.clientId),
        isNull(posts.deletedAt),
        sql`${postVersions.snapshot} -> 'media' @> ${JSON.stringify([{ media_asset_id: asset.id }])}::jsonb`,
        sql`exists (select 1 from ${approvals} where ${approvals.postId} = ${postVersions.postId} and ${approvals.postVersion} = ${postVersions.version})`,
      ),
    )
    .limit(limit);
}

/** A mídia é vídeo (o comentário com tempo exige vídeo; V-D13). */
export function assetIsVideo(asset: Pick<DeliveryAsset, 'mimeType'>): boolean {
  return isVideoMime(asset.mimeType);
}

/**
 * Contador de rodadas como o cliente vê (V-D7): só com limite combinado; o aviso de rodada extra
 * perto de "Solicitar ajustes" só para quem decide.
 */
export function clientRounds(
  summary: RevisionRoundsSummary | null,
  decides: boolean,
): ClientRoundsView {
  if (summary === null) {
    return { counter: null, extraWarning: null };
  }
  return {
    counter: clientRoundsText(summary),
    extraWarning: decides ? clientExtraWarning(summary) : null,
  };
}
