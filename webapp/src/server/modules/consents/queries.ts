import 'server-only';
import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy, imageConsentPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  imageConsentMedia,
  imageConsentPostTakedowns,
  imageConsents,
  mediaAssets,
  postMedia,
  posts,
  users,
} from '@/server/db/schema';
import { formatDate, formatDateTime } from '@/server/lib/dates';
import { NotFoundError } from '@/server/lib/errors';
import { memoizePerRequest, memoizePerRequestByQuery } from '@/server/lib/request-memo';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { ConsentChannel, ImageSubjectKind, type PatientPresence, PostStatus } from '@/shared/enums';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import { captionExcerpt } from '@/shared/rules/approvals';
import {
  CONSENT_STATUS_LABELS,
  type ConsentListFilter,
  type ConsentStatus,
  consentDateLabel,
  isExpiringSoon,
  matchesConsentFilter,
  parseConsentListFilter,
  revokeQuestion,
  withdrawOutcomeFor,
} from '@/shared/rules/consents';
import { isImageMime } from '@/shared/rules/media';
import { consentInUse } from './files';
import {
  type ClientBasics,
  clientBasicsOf,
  clientToday,
  decryptConsentNames,
  findConsentByUlid,
  type ImageConsentRow,
  pendingTakedownPostIds,
  statusOf,
} from './records';

/**
 * Leituras das autorizações de imagem (ESPEC-FASE-5, C.4 e C.5; trilha C1). Lista pelo
 * `tenantScope` de quem lê **e** pelo cliente aberto; termo por ULID sem escopo (a policy responde
 * 403 para o termo de outro cliente). Os nomes só são decifrados para quem tem `consents.view`
 * (todas as leituras daqui exigem `view`); o criador vê só a contagem (`countClientConsents`).
 */

export interface ConsentCounts {
  total: number;
  valid: number;
  incomplete: number;
  expired: number;
  revoked: number;
}

function emptyCounts(): ConsentCounts {
  return { total: 0, valid: 0, incomplete: 0, expired: 0, revoked: 0 };
}

/**
 * Contagem das autorizações do cliente por situação no dia de hoje, no fuso do cliente (C2: link
 * "Autorizações de imagem (N)" na página do cliente; o criador vê "2 autorizações válidas"). Sem
 * nome; quem chama decide quem vê (a página do cliente já passou pela policy do cliente).
 */
export async function countClientConsents(
  clientId: number,
  now: Date = new Date(),
  db: DbOrTx = getDb(),
): Promise<ConsentCounts> {
  const client = await clientBasicsOf(db, clientId);
  if (client === null) {
    return emptyCounts();
  }
  const today = clientToday(client, now);
  const [row] = await db
    .select({
      total: count(),
      revoked: sql<number>`count(*) filter (where ${imageConsents.revokedAt} is not null)`,
      expired: sql<number>`count(*) filter (where ${imageConsents.revokedAt} is null and ${imageConsents.validUntil} < ${today})`,
      incomplete: sql<number>`count(*) filter (where ${imageConsents.revokedAt} is null and (${imageConsents.validUntil} is null or ${imageConsents.validUntil} >= ${today}) and ${imageConsents.filePath} is null)`,
    })
    .from(imageConsents)
    .where(eq(imageConsents.clientId, clientId));
  if (row === undefined) {
    return emptyCounts();
  }
  const total = Number(row.total);
  const revoked = Number(row.revoked);
  const expired = Number(row.expired);
  const incomplete = Number(row.incomplete);
  return { total, revoked, expired, incomplete, valid: total - revoked - expired - incomplete };
}

// ---------------------------------------------------------------------------
// Lista

export interface ConsentListItem {
  ulid: string;
  status: ConsentStatus;
  statusLabel: string;
  subjectName: string;
  subjectKindLabel: string;
  subjectIsMinor: boolean;
  signedOnLabel: string;
  /** "Sem prazo" quando o termo não tem validade. */
  validUntilLabel: string;
  expiringSoon: boolean;
  mediaCount: number;
  pendingTakedowns: number;
}

export interface ConsentListPage {
  client: { ulid: string; name: string; medical: boolean; archived: boolean };
  filter: ConsentListFilter;
  counts: ConsentCounts;
  items: ConsentListItem[];
  canManage: boolean;
}

async function clientForConsents(ctx: RequestContext, clientUlid: string): Promise<ClientBasics> {
  const found = await findClientByUlid(clientUlid);
  assertCan(ctx, clientPolicy, 'view', found);
  assertCan(ctx, imageConsentPolicy, 'view', { clientId: found.id });
  const client = await clientBasicsOf(getDb(), found.id);
  if (client === null) {
    throw new NotFoundError('Este cliente não existe mais. Volte para a lista de clientes.');
  }
  return client;
}

/** Ordem da lista: situação (válidas e incompletas primeiro), depois as mais novas. */
const STATUS_ORDER: Readonly<Record<ConsentStatus, number>> = Object.freeze({
  incomplete: 0,
  valid: 1,
  expired: 2,
  revoked: 3,
});

/**
 * `/painel/clientes/[ulid]/autorizacoes` (C.5): `consents.view` global e no cliente (agência). Cada
 * termo com situação, validade e quantas mídias liga; o filtro `?situacao=` vem da URL.
 */
export async function listClientConsents(
  ctx: RequestContext,
  input: { clientUlid: string; status?: unknown },
  now: Date = new Date(),
): Promise<ConsentListPage> {
  assertCan(ctx, imageConsentPolicy, 'viewAny');
  const client = await clientForConsents(ctx, input.clientUlid);
  const filter = parseConsentListFilter(input.status);
  const db = getDb();
  const today = clientToday(client, now);
  const rows = await db
    .select()
    .from(imageConsents)
    .where(and(tenantScope(ctx, imageConsents.clientId), eq(imageConsents.clientId, client.id)))
    .orderBy(desc(imageConsents.createdAt), desc(imageConsents.id));
  const ids = rows.map((row) => row.id);
  const mediaCounts = new Map<number, number>();
  if (ids.length > 0) {
    const counted = await db
      .select({ consentId: imageConsentMedia.imageConsentId, total: count() })
      .from(imageConsentMedia)
      .where(inArray(imageConsentMedia.imageConsentId, ids))
      .groupBy(imageConsentMedia.imageConsentId);
    for (const row of counted) {
      mediaCounts.set(row.consentId, Number(row.total));
    }
  }
  const counts = emptyCounts();
  const items: ConsentListItem[] = [];
  for (const row of rows) {
    const status = statusOf(row, today);
    counts.total += 1;
    counts[status] += 1;
    if (!matchesConsentFilter(status, filter)) {
      continue;
    }
    const names = decryptConsentNames(row);
    const pending =
      status === 'revoked' || status === 'expired'
        ? (await pendingTakedownPostIds(db, row.id)).length
        : 0;
    items.push({
      ulid: row.ulid,
      status,
      statusLabel: CONSENT_STATUS_LABELS[status],
      subjectName: names.subjectName,
      subjectKindLabel: ImageSubjectKind.label(row.subjectKind),
      subjectIsMinor: row.subjectIsMinor,
      signedOnLabel: consentDateLabel(row.signedOn),
      validUntilLabel: row.validUntil === null ? 'Sem prazo' : consentDateLabel(row.validUntil),
      expiringSoon: status === 'valid' && isExpiringSoon(row.validUntil, today),
      mediaCount: mediaCounts.get(row.id) ?? 0,
      pendingTakedowns: pending,
    });
  }
  items.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
  return {
    client: {
      ulid: client.ulid,
      name: client.name,
      medical: client.medical,
      archived: client.archived,
    },
    filter,
    counts,
    items,
    canManage: !client.archived && can(ctx, imageConsentPolicy, 'update', { clientId: client.id }),
  };
}

/** Cabeçalho do formulário "Cadastrar autorização" (`/nova`): `consents.manage` no cliente. */
export async function getConsentFormContext(
  ctx: RequestContext,
  clientUlid: string,
  now: Date = new Date(),
): Promise<{ client: { ulid: string; name: string }; today: string }> {
  assertCan(ctx, imageConsentPolicy, 'create');
  const found = await findClientByUlid(clientUlid);
  assertCan(ctx, clientPolicy, 'view', found);
  assertCan(ctx, imageConsentPolicy, 'create', { clientId: found.id });
  const client = await clientBasicsOf(getDb(), found.id);
  if (client === null || client.archived) {
    throw new NotFoundError('Este cliente não existe mais. Volte para a lista de clientes.');
  }
  return { client: { ulid: client.ulid, name: client.name }, today: clientToday(client, now) };
}

// ---------------------------------------------------------------------------
// Detalhe

export interface ConsentMediaItem {
  ulid: string;
  filename: string;
  thumbUrl: string | null;
  isImage: boolean;
  presence: PatientPresence;
  /** Posts em andamento (voltariam a rascunho) e publicados que usam a mídia. */
  inFlightPosts: number;
  publishedPosts: number;
}

export interface ConsentTakedownItem {
  postUlid: string;
  postUrl: string;
  excerpt: string;
  publishedAtLabel: string | null;
  permalink: string | null;
}

export interface ConsentDoneTakedown {
  postUlid: string;
  postUrl: string;
  byName: string;
  atLabel: string;
  note: string | null;
}

export interface ConsentDetail {
  client: { ulid: string; name: string; medical: boolean; archived: boolean };
  /** Hoje no fuso do cliente (limite da data da assinatura no formulário). */
  today: string;
  consent: {
    ulid: string;
    status: ConsentStatus;
    statusLabel: string;
    subjectKind: ImageRow['subjectKind'];
    subjectKindLabel: string;
    subjectName: string;
    subjectIsMinor: boolean;
    guardianName: string | null;
    purpose: string;
    channels: string[];
    channelLabels: string[];
    signedOn: string;
    signedOnLabel: string;
    validUntil: string | null;
    validUntilLabel: string;
    expiringSoon: boolean;
    hasFile: boolean;
    fileMime: string | null;
    fileUrl: string | null;
    revokedAtLabel: string | null;
    revokedByName: string | null;
    revocationNote: string | null;
    createdAtLabel: string;
    inUse: boolean;
  };
  media: ConsentMediaItem[];
  /** Posts em andamento e publicados com as mídias do termo (a pergunta de "Revogar"). */
  impact: { inFlight: number; published: number; question: string };
  pendingTakedowns: ConsentTakedownItem[];
  doneTakedowns: ConsentDoneTakedown[];
  permissions: {
    canManage: boolean;
    canEdit: boolean;
    /** Anexar ou trocar o termo assinado. */
    canUpload: boolean;
    canLink: boolean;
    canRevoke: boolean;
    canDelete: boolean;
    /** "Já retirei do ar" nos posts publicados que precisam sair. */
    canAcknowledge: boolean;
  };
}

type ImageRow = ImageConsentRow;

/**
 * `/painel/clientes/[ulid]/autorizacoes/[consentUlid]` (C.5): `consents.view` no cliente (agência).
 * O termo de outro cliente → 403 (policy); de outro cliente pela URL do cliente errado → 404.
 */
export async function getImageConsent(
  ctx: RequestContext,
  input: { clientUlid: string; consentUlid: string },
  now: Date = new Date(),
): Promise<ConsentDetail> {
  const row = await findConsentByUlid(input.consentUlid);
  assertCan(ctx, imageConsentPolicy, 'view', row);
  const client = await clientBasicsOf(getDb(), row.clientId);
  if (client === null || client.ulid !== input.clientUlid) {
    throw new NotFoundError(
      'Esta autorização não existe mais. Volte para a lista de autorizações do cliente.',
    );
  }
  const db = getDb();
  const today = clientToday(client, now);
  const status = statusOf(row, today);
  const names = decryptConsentNames(row);

  const mediaRows = await db
    .select({
      id: mediaAssets.id,
      ulid: mediaAssets.ulid,
      filename: mediaAssets.filename,
      mimeType: mediaAssets.mimeType,
      presence: mediaAssets.patientPresence,
      thumbPath: mediaAssets.localThumbPath,
      localPath: mediaAssets.localPath,
      deletedAt: mediaAssets.deletedAt,
    })
    .from(imageConsentMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, imageConsentMedia.mediaAssetId))
    .where(eq(imageConsentMedia.imageConsentId, row.id))
    .orderBy(asc(mediaAssets.filename), asc(mediaAssets.id));
  const mediaIds = mediaRows.map((media) => media.id);
  const usage =
    mediaIds.length === 0
      ? []
      : await db
          .selectDistinct({
            mediaId: postMedia.mediaAssetId,
            postId: posts.id,
            status: posts.status,
          })
          .from(postMedia)
          .innerJoin(posts, and(eq(posts.id, postMedia.postId), isNull(posts.deletedAt)))
          .where(inArray(postMedia.mediaAssetId, mediaIds));
  const inFlightPosts = new Set<number>();
  const publishedPosts = new Set<number>();
  const perMedia = new Map<number, { inFlight: number; published: number }>();
  for (const use of usage) {
    const outcome = withdrawOutcomeFor(use.status);
    const entry = perMedia.get(use.mediaId) ?? { inFlight: 0, published: 0 };
    if (outcome === 'drafted') {
      inFlightPosts.add(use.postId);
      entry.inFlight += 1;
    } else if (use.status === PostStatus.Published) {
      publishedPosts.add(use.postId);
      entry.published += 1;
    }
    perMedia.set(use.mediaId, entry);
  }

  const pendingIds =
    status === 'revoked' || status === 'expired' ? await pendingTakedownPostIds(db, row.id) : [];
  const pendingRows =
    pendingIds.length === 0
      ? []
      : await db
          .select({
            ulid: posts.ulid,
            caption: posts.caption,
            publishedAt: posts.publishedAt,
            permalink: posts.externalPermalink,
          })
          .from(posts)
          .where(inArray(posts.id, pendingIds))
          .orderBy(desc(posts.publishedAt), desc(posts.id));
  const doneRows = await db
    .select({
      postUlid: posts.ulid,
      byName: imageConsentPostTakedowns.acknowledgedByName,
      at: imageConsentPostTakedowns.acknowledgedAt,
      note: imageConsentPostTakedowns.note,
    })
    .from(imageConsentPostTakedowns)
    .innerJoin(posts, eq(posts.id, imageConsentPostTakedowns.postId))
    .where(eq(imageConsentPostTakedowns.imageConsentId, row.id))
    .orderBy(desc(imageConsentPostTakedowns.acknowledgedAt));
  const [revoker] =
    row.revokedBy === null
      ? []
      : await db
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, row.revokedBy))
          .limit(1);

  const inUse = await consentInUse(db, row.id);
  // Cliente arquivado: dá para revogar, excluir e registrar retiradas (o termo pode precisar sair
  // do ar), mas não cadastrar, editar, anexar nem ligar.
  const manageAny = can(ctx, imageConsentPolicy, 'update', row);
  const manage = !client.archived && manageAny;
  const live = status !== 'revoked';
  const timeZone = client.timezone;
  return {
    client: {
      ulid: client.ulid,
      name: client.name,
      medical: client.medical,
      archived: client.archived,
    },
    today,
    consent: {
      ulid: row.ulid,
      status,
      statusLabel: CONSENT_STATUS_LABELS[status],
      subjectKind: row.subjectKind,
      subjectKindLabel: ImageSubjectKind.label(row.subjectKind),
      subjectName: names.subjectName,
      subjectIsMinor: row.subjectIsMinor,
      guardianName: names.guardianName,
      purpose: row.purpose,
      channels: row.channels,
      channelLabels: row.channels.map((channel) =>
        (ConsentChannel.values as readonly string[]).includes(channel)
          ? ConsentChannel.label(channel as ConsentChannel)
          : channel,
      ),
      signedOn: row.signedOn,
      signedOnLabel: consentDateLabel(row.signedOn),
      validUntil: row.validUntil,
      validUntilLabel: row.validUntil === null ? 'Sem prazo' : consentDateLabel(row.validUntil),
      expiringSoon: status === 'valid' && isExpiringSoon(row.validUntil, today),
      hasFile: row.filePath !== null,
      fileMime: row.fileMime,
      fileUrl:
        row.filePath === null ? null : `/api/autorizacoes/${encodeURIComponent(row.ulid)}/arquivo`,
      revokedAtLabel: row.revokedAt === null ? null : formatDateTime(row.revokedAt, timeZone),
      revokedByName: revoker?.name ?? null,
      revocationNote: row.revocationNote,
      createdAtLabel: formatDate(row.createdAt, timeZone),
      inUse,
    },
    media: mediaRows.map((media) => ({
      ulid: media.ulid,
      filename: media.filename,
      thumbUrl:
        media.deletedAt === null &&
        (media.thumbPath !== null || (isImageMime(media.mimeType) && media.localPath !== null))
          ? MEDIA_ROUTES.file(media.ulid, 'miniatura')
          : null,
      isImage: isImageMime(media.mimeType),
      presence: media.presence,
      inFlightPosts: perMedia.get(media.id)?.inFlight ?? 0,
      publishedPosts: perMedia.get(media.id)?.published ?? 0,
    })),
    impact: {
      inFlight: inFlightPosts.size,
      published: publishedPosts.size,
      question: revokeQuestion(inFlightPosts.size, publishedPosts.size),
    },
    pendingTakedowns: pendingRows.map((post) => ({
      postUlid: post.ulid,
      postUrl: `/painel/posts/${encodeURIComponent(post.ulid)}`,
      excerpt: captionExcerpt(post.caption, 120),
      publishedAtLabel:
        post.publishedAt === null ? null : formatDateTime(post.publishedAt, timeZone),
      permalink: post.permalink,
    })),
    doneTakedowns: doneRows.map((done) => ({
      postUlid: done.postUlid,
      postUrl: `/painel/posts/${encodeURIComponent(done.postUlid)}`,
      byName: done.byName,
      atLabel: formatDateTime(done.at, timeZone),
      note: done.note,
    })),
    permissions: {
      canManage: manage,
      canEdit: manage && live,
      canUpload: manage && live && !(row.filePath !== null && inUse),
      canLink: manage && (status === 'valid' || status === 'incomplete'),
      canRevoke: manageAny && live,
      canDelete: can(ctx, imageConsentPolicy, 'delete', row),
      canAcknowledge: can(ctx, imageConsentPolicy, 'acknowledgeTakedown', row),
    },
  };
}

// ---------------------------------------------------------------------------
// Biblioteca: termos para ligar

export interface ConsentOption {
  ulid: string;
  label: string;
  status: ConsentStatus;
}

/**
 * Termos que podem receber mídia (válidos e incompletos) do cliente, para "Ligar autorização" na
 * Biblioteca. Só para quem tem `consents.manage` no cliente (senão lista vazia); o rótulo traz o nome
 * (quem cuida das autorizações também tem `consents.view`).
 */
export async function consentOptionsForClient(
  ctx: RequestContext,
  clientId: number,
  now: Date = new Date(),
): Promise<ConsentOption[]> {
  if (!can(ctx, imageConsentPolicy, 'link', { clientId })) {
    return [];
  }
  const client = await clientBasicsOf(getDb(), clientId);
  if (client === null || client.archived) {
    return [];
  }
  const today = clientToday(client, now);
  const rows = await getDb()
    .select()
    .from(imageConsents)
    .where(
      and(
        tenantScope(ctx, imageConsents.clientId),
        eq(imageConsents.clientId, clientId),
        isNull(imageConsents.revokedAt),
      ),
    )
    .orderBy(desc(imageConsents.createdAt), desc(imageConsents.id));
  const canSeeNames = can(ctx, imageConsentPolicy, 'view', { clientId });
  return rows.flatMap((row) => {
    const status = statusOf(row, today);
    if (status !== 'valid' && status !== 'incomplete') {
      return [];
    }
    const name = canSeeNames ? decryptConsentNames(row).subjectName : 'Autorização';
    const validity =
      row.validUntil === null ? 'sem prazo' : `até ${consentDateLabel(row.validUntil)}`;
    return [
      {
        ulid: row.ulid,
        status,
        label: `${name} — ${CONSENT_STATUS_LABELS[status].toLowerCase()}, ${validity}`,
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// Leituras das páginas (uma vez por requisição: página e `generateMetadata`, B-26)

export const loadClientConsents = memoizePerRequestByQuery((ctx, query) =>
  listClientConsents(ctx, {
    clientUlid: typeof query.cliente === 'string' ? query.cliente : '',
    status: query.situacao,
  }),
);

export const loadImageConsent = memoizePerRequestByQuery((ctx, query) =>
  getImageConsent(ctx, {
    clientUlid: typeof query.cliente === 'string' ? query.cliente : '',
    consentUlid: typeof query.termo === 'string' ? query.termo : '',
  }),
);

export const loadConsentFormContext = memoizePerRequest((ctx, clientUlid) =>
  getConsentFormContext(ctx, clientUlid),
);
