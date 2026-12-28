import 'server-only';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  type SQL,
  sql,
} from 'drizzle-orm';
import { clampPage, totalPagesFor } from '@/components/ui/pagination-logic';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy, galleryPolicy } from '@/server/authz/policies';
import { assertCan, can, isAgency } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import {
  clients,
  contracts,
  financeEntries,
  galleries,
  galleryComments,
  galleryDownloads,
  galleryEvents,
  galleryItems,
  galleryReviewers,
  gallerySelectionItems,
  gallerySubmissions,
  gallerySuggestions,
  mediaAssets,
  mediaFolders,
  serviceCatalogItems,
  users,
} from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import { displayTimezone, findClientByUlid } from '@/server/modules/clients/queries';
import { purgedNoticeFor, retentionLineFor } from '@/server/modules/galleries/retention';
import {
  type GalleryCommentShortcut,
  GalleryDownloadStatus,
  GalleryEventKind,
  type GalleryItemKind,
  GalleryMode,
  GalleryPackageSource,
  GalleryProofStatus,
  type GalleryReviewerRole,
  GalleryStatus,
  type GallerySubmissionChannel,
  UserType,
} from '@/shared/enums';
import { GALLERY_DEADLINE_PASSED_FILTER, type GalleryStatusFilter } from '@/shared/galleries-view';
import {
  extrasSettled,
  GALLERY_LIMITS,
  type GalleryExtrasState,
  type GalleryExtrasStateInput,
  type GalleryTimeState,
  galleryExtrasState,
  galleryHasReleased,
  galleryTimeState,
  naturalCompare,
  type WatermarkConfig,
} from '@/shared/rules/galleries';
import { latestSubmissionExtras } from './extras';
import { assertClientActive, findGalleryByUlid, type GalleryRow } from './records';

/**
 * Consultas das telas da agência (ESPEC-FASES-2-4, F.5.3). Nada de id interno, token, PIN ou
 * cifrado sai daqui: só ULIDs, nomes, contagens e datas (convertidas no fuso do cliente na tela).
 * Listas passam por `tenantScope`; a galeria aberta por ULID vem sem escopo e a negativa é da
 * policy (403), com cliente arquivado em 404 antes dela.
 */

export const GALLERY_LIST_PAGE_SIZE = 20;
export const GALLERY_ACTIVITY_PAGE_SIZE = 50;
export const CLIENT_GALLERIES_LIMIT = 5;

export interface GalleryListRow {
  ulid: string;
  title: string;
  clientUlid: string;
  clientName: string;
  timeZone: string;
  status: GalleryStatus;
  statusLabel: string;
  mode: GalleryMode;
  containsPatients: boolean;
  itemCount: number;
  selectedCount: number;
  includedCount: number | null;
  selectionDueAt: Date | null;
  expiresAt: Date | null;
  lastActivityAt: Date | null;
  createdAt: Date;
  time: GalleryTimeState;
}

function assertAgencyArea(ctx: RequestContext): void {
  assertCan(ctx, galleryPolicy, 'viewAny');
  if (!isAgency(ctx)) {
    throw new ForbiddenError();
  }
}

async function countsByGallery(galleryIds: readonly number[]) {
  const items = new Map<number, number>();
  const selected = new Map<number, number>();
  if (galleryIds.length === 0) {
    return { items, selected };
  }
  const db = getDb();
  for (const row of await db
    .select({ galleryId: galleryItems.galleryId, total: count() })
    .from(galleryItems)
    .where(inArray(galleryItems.galleryId, [...galleryIds]))
    .groupBy(galleryItems.galleryId)) {
    items.set(row.galleryId, row.total);
  }
  for (const row of await db
    .select({ galleryId: gallerySelectionItems.galleryId, total: count() })
    .from(gallerySelectionItems)
    .where(inArray(gallerySelectionItems.galleryId, [...galleryIds]))
    .groupBy(gallerySelectionItems.galleryId)) {
    selected.set(row.galleryId, row.total);
  }
  return { items, selected };
}

function toListRows(
  rows: Array<{
    gallery: GalleryRow;
    clientUlid: string;
    clientName: string;
    clientTimezone: string | null;
  }>,
  counts: Awaited<ReturnType<typeof countsByGallery>>,
  now: Date,
): GalleryListRow[] {
  return rows.map(({ gallery, clientUlid, clientName, clientTimezone }) => ({
    ulid: gallery.ulid,
    title: gallery.title,
    clientUlid,
    clientName,
    timeZone: displayTimezone(clientTimezone),
    status: gallery.status,
    statusLabel: GalleryStatus.label(gallery.status),
    mode: gallery.mode,
    containsPatients: gallery.containsPatients,
    itemCount: counts.items.get(gallery.id) ?? 0,
    selectedCount: counts.selected.get(gallery.id) ?? 0,
    includedCount: gallery.includedCount,
    selectionDueAt: gallery.selectionDueAt,
    expiresAt: gallery.expiresAt,
    lastActivityAt: gallery.lastActivityAt,
    createdAt: gallery.createdAt,
    time: galleryTimeState({
      now,
      status: gallery.status,
      selectionDueAt: gallery.selectionDueAt,
      expiresAt: gallery.expiresAt,
      hasReleased: galleryHasReleased(gallery),
    }),
  }));
}

/**
 * Filtro de situação da lista: uma situação, ou o calculado "Link expirado" (aberta com o prazo
 * de escolha já passado, F.6.1; o rótulo mudou na Fase 5, G.5).
 */
function statusCondition(filter: GalleryStatusFilter | null, now: Date): SQL | undefined {
  if (filter === null) {
    return undefined;
  }
  if (filter === GALLERY_DEADLINE_PASSED_FILTER) {
    return and(eq(galleries.status, GalleryStatus.Open), lte(galleries.selectionDueAt, now));
  }
  return eq(galleries.status, filter);
}

/**
 * `/painel/galerias`: as galerias dos clientes que a pessoa alcança (`tenantScope`), sem as de
 * cliente arquivado, filtro opcional por cliente e situação, 20 por página, as mais recentes
 * primeiro, com o número de fotos, o de escolhidas, o prazo e a última atividade.
 */
export async function listGalleries(
  ctx: RequestContext,
  filters: { clientUlid?: string | null; status?: GalleryStatusFilter | null; page?: unknown } = {},
  now: Date = new Date(),
): Promise<{ rows: GalleryListRow[]; page: number; totalPages: number; total: number }> {
  assertAgencyArea(ctx);
  const db = getDb();
  let clientId: number | null = null;
  if (filters.clientUlid) {
    const client = await findClientByUlid(filters.clientUlid, db);
    assertCan(ctx, clientPolicy, 'view', client);
    clientId = client.id;
  }
  const where = and(
    tenantScope(ctx, galleries.clientId),
    isNull(clients.deletedAt),
    clientId === null ? undefined : eq(galleries.clientId, clientId),
    statusCondition(filters.status ?? null, now),
  );
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(galleries)
    .innerJoin(clients, eq(clients.id, galleries.clientId))
    .where(where);
  const totalPages = totalPagesFor(total, GALLERY_LIST_PAGE_SIZE);
  const page = clampPage(filters.page, totalPages);
  const rows = await db
    .select({
      gallery: galleries,
      clientUlid: clients.ulid,
      clientName: clients.name,
      clientTimezone: clients.timezone,
    })
    .from(galleries)
    .innerJoin(clients, eq(clients.id, galleries.clientId))
    .where(where)
    .orderBy(desc(galleries.createdAt), desc(galleries.id))
    .limit(GALLERY_LIST_PAGE_SIZE)
    .offset((page - 1) * GALLERY_LIST_PAGE_SIZE);
  const counts = await countsByGallery(rows.map((row) => row.gallery.id));
  return { rows: toListRows(rows, counts, now), page, totalPages, total };
}

/** Seção "Galerias" da página do cliente: as 5 mais recentes. */
export async function listClientGalleries(
  ctx: RequestContext,
  clientUlid: string,
  now: Date = new Date(),
): Promise<GalleryListRow[]> {
  assertAgencyArea(ctx);
  const db = getDb();
  const client = await findClientByUlid(clientUlid, db);
  assertCan(ctx, clientPolicy, 'view', client);
  const rows = await db
    .select({
      gallery: galleries,
      clientUlid: clients.ulid,
      clientName: clients.name,
      clientTimezone: clients.timezone,
    })
    .from(galleries)
    .innerJoin(clients, eq(clients.id, galleries.clientId))
    .where(and(tenantScope(ctx, galleries.clientId), eq(galleries.clientId, client.id)))
    .orderBy(desc(galleries.createdAt), desc(galleries.id))
    .limit(CLIENT_GALLERIES_LIMIT);
  const counts = await countsByGallery(rows.map((row) => row.gallery.id));
  return toListRows(rows, counts, now);
}

export type ReviewerLinkState = 'portal' | 'pending' | 'active' | 'revoked' | 'locked';

export interface GalleryAdminItem {
  ulid: string;
  /**
   * Número da foto (ordem de entrada, a mesma do CSV, do comprovante e do "Registrar escolha pela
   * agência"); a grade mostra em ordem natural do nome.
   */
  number: number;
  kind: GalleryItemKind;
  filename: string;
  highlighted: boolean;
  proofStatus: GalleryProofStatus;
  /** A prova no ar é da marca atual (ou o item não precisa de prova). */
  proofCurrent: boolean;
  selected: boolean;
  released: boolean;
  hasFinal: boolean;
  hasExternalFinal: boolean;
  /** O arquivo saiu do servidor ("Apagar fotos agora", tempo de guarda): a grade mostra "Arquivo apagado". */
  fileDeleted: boolean;
}

/** Quadro "Tempo de guarda" da aba Configurações e o aviso da galeria com fotos apagadas (G.5). */
export interface GalleryRetentionView {
  /** "Guardar até eu excluir" ligado. */
  hold: boolean;
  /** "Fotos não entregues: apagam em 12/03/2027. Entregues: até você excluir." (ou a linha do hold). */
  line: string;
  rawPurged: boolean;
  deliveredPurged: boolean;
  /** "As fotos desta galeria foram apagadas em 12/03 (tempo de guarda)…", ou nulo. */
  notice: string | null;
}

export interface GalleryAdminReviewer {
  ulid: string;
  name: string;
  email: string | null;
  phone: string | null;
  role: GalleryReviewerRole;
  linkState: ReviewerLinkState;
  linkIssuedAt: Date | null;
  linkRevokedAt: Date | null;
  firstOpenedAt: Date | null;
  lastOpenedAt: Date | null;
}

export interface GalleryAdmin {
  gallery: {
    ulid: string;
    title: string;
    message: string | null;
    sessionDate: string | null;
    mode: GalleryMode;
    status: GalleryStatus;
    statusLabel: string;
    includedCount: number | null;
    allowExtras: boolean;
    extraPriceCents: number | null;
    selectionDueAt: Date | null;
    expiresAt: Date | null;
    /** Pacote congelado (G5-D3): origem, nome e valor copiados na criação/configuração. */
    packageSource: GalleryRow['packageSource'];
    packageName: string | null;
    packagePriceCents: number | null;
    /** ULID do pacote do catálogo ou do contrato de origem (nulo em "Personalizado" ou apagado). */
    packageRefUlid: string | null;
    containsPatients: boolean;
    hasPin: boolean;
    pinChangedAt: Date | null;
    watermark: WatermarkConfig;
    watermarkOnGrid: boolean;
    lockVersion: number;
    round: number;
    selectionVersion: number;
    releaseVersion: number;
    publishedAt: Date | null;
    submittedAt: Date | null;
    deliveredAt: Date | null;
    closedAt: Date | null;
    lastActivityAt: Date | null;
  };
  client: { ulid: string; name: string; timeZone: string };
  /** Pasta "Galerias › {título}" na biblioteca (destino do "Enviar fotos"); nula se foi apagada. */
  folderUlid: string | null;
  time: GalleryTimeState;
  items: GalleryAdminItem[];
  reviewers: GalleryAdminReviewer[];
  proofs: { total: number; ready: number; pending: number; failed: number };
  selectedCount: number;
  retention: GalleryRetentionView;
  /** `purge`: "Guardar até eu excluir", "Apagar fotos agora" e a caixa do excluir (`galleries.purge`). */
  can: { manage: boolean; share: boolean; deliver: boolean; delete: boolean; purge: boolean };
}

function reviewerLinkState(reviewer: typeof galleryReviewers.$inferSelect): ReviewerLinkState {
  if (reviewer.userId !== null) return 'portal';
  if (reviewer.linkRevokedAt !== null) return 'revoked';
  if (reviewer.lockedAt !== null) return 'locked';
  if (reviewer.tokenHash === null) return 'pending';
  return 'active';
}

/** Galeria aberta por ULID para uma tela da agência (404, arquivado 404, depois a policy). */
async function galleryForScreen(ctx: RequestContext, galleryUlid: string) {
  const db = getDb();
  const gallery = await findGalleryByUlid(galleryUlid, db);
  const client = await assertClientActive(db, gallery.clientId);
  assertCan(ctx, galleryPolicy, 'viewActivity', gallery);
  return { gallery, client };
}

/**
 * ULID da origem do pacote congelado (G5-D3), para a aba Configurações voltar à mesma opção: o
 * pacote do catálogo (é da agência, sem `client_id`) ou o contrato do mesmo cliente (com escopo).
 * Nulo em "Personalizado" ou quando a origem já foi apagada (a FK zera).
 */
async function galleryPackageRefUlid(
  ctx: RequestContext,
  gallery: GalleryRow,
): Promise<string | null> {
  const db = getDb();
  if (
    gallery.packageSource === GalleryPackageSource.Catalog &&
    gallery.packageCatalogItemId !== null
  ) {
    const [row] = await db
      .select({ ulid: serviceCatalogItems.ulid })
      .from(serviceCatalogItems)
      .where(eq(serviceCatalogItems.id, gallery.packageCatalogItemId))
      .limit(1);
    return row?.ulid ?? null;
  }
  if (
    gallery.packageSource === GalleryPackageSource.Contract &&
    gallery.packageContractId !== null
  ) {
    const [row] = await db
      .select({ ulid: contracts.ulid })
      .from(contracts)
      .where(
        and(
          eq(contracts.id, gallery.packageContractId),
          eq(contracts.clientId, gallery.clientId),
          tenantScope(ctx, contracts.clientId),
        ),
      )
      .limit(1);
    return row?.ulid ?? null;
  }
  return null;
}

/**
 * Detalhe da galeria na agência (abas Fotos, Pessoas, Configurações): a galeria, as fotos em
 * ordem natural do nome, a situação das provas, as pessoas com o estado do link (sem token) e o
 * que a pessoa pode fazer.
 */
export async function getGalleryAdmin(
  ctx: RequestContext,
  galleryUlid: string,
  now: Date = new Date(),
): Promise<GalleryAdmin> {
  const { gallery, client } = await galleryForScreen(ctx, galleryUlid);
  const db = getDb();
  const [itemRows, selectedRows, reviewerRows, folderRows] = await Promise.all([
    db
      .select()
      .from(galleryItems)
      .where(and(tenantScope(ctx, galleryItems.clientId), eq(galleryItems.galleryId, gallery.id))),
    db
      .select({ itemId: gallerySelectionItems.itemId })
      .from(gallerySelectionItems)
      .where(eq(gallerySelectionItems.galleryId, gallery.id)),
    db
      .select()
      .from(galleryReviewers)
      .where(
        and(
          tenantScope(ctx, galleryReviewers.clientId),
          eq(galleryReviewers.galleryId, gallery.id),
        ),
      )
      .orderBy(asc(galleryReviewers.id)),
    gallery.mediaFolderId === null
      ? Promise.resolve([])
      : db
          .select({ ulid: mediaFolders.ulid })
          .from(mediaFolders)
          .where(
            and(
              eq(mediaFolders.id, gallery.mediaFolderId),
              eq(mediaFolders.clientId, gallery.clientId),
              tenantScope(ctx, mediaFolders.clientId),
            ),
          )
          .limit(1),
  ]);
  const packageRefUlid = await galleryPackageRefUlid(ctx, gallery);
  const assetIds = [
    ...new Set(
      itemRows.flatMap((item) =>
        item.finalMediaAssetId === null
          ? [item.mediaAssetId]
          : [item.mediaAssetId, item.finalMediaAssetId],
      ),
    ),
  ];
  const deletedAssets = new Set(
    assetIds.length === 0
      ? []
      : (
          await db
            .select({ id: mediaAssets.id })
            .from(mediaAssets)
            .where(
              and(
                inArray(mediaAssets.id, assetIds),
                eq(mediaAssets.clientId, gallery.clientId),
                tenantScope(ctx, mediaAssets.clientId),
                isNotNull(mediaAssets.deletedAt),
              ),
            )
        ).map((row) => row.id),
  );
  const purgedNotice = await purgedNoticeFor(db, gallery);
  const selected = new Set(selectedRows.map((row) => row.itemId));
  const numbers = new Map(
    [...itemRows]
      .sort((a, b) => a.position - b.position || a.id - b.id)
      .map((item, index) => [item.id, index + 1]),
  );
  const sortedItems = [...itemRows].sort(
    (a, b) => naturalCompare(a.originalFilename, b.originalFilename) || a.position - b.position,
  );
  let ready = 0;
  let pending = 0;
  let failed = 0;
  const items = sortedItems.map((item) => {
    const proofCurrent =
      item.proofStatus === GalleryProofStatus.Ready &&
      (item.kind !== 'photo' || item.proofWatermarkHash === gallery.watermarkHash);
    if (item.proofStatus === GalleryProofStatus.Failed) failed++;
    else if (proofCurrent) ready++;
    else pending++;
    return {
      ulid: item.ulid,
      number: numbers.get(item.id) ?? 0,
      kind: item.kind,
      filename: item.originalFilename,
      highlighted: item.highlighted,
      proofStatus: item.proofStatus,
      proofCurrent,
      selected: selected.has(item.id),
      released: item.releasedAt !== null,
      hasFinal: item.finalMediaAssetId !== null,
      hasExternalFinal: item.externalFinalUrl !== null,
      fileDeleted: deletedAssets.has(item.mediaAssetId),
    };
  });
  return {
    gallery: {
      ulid: gallery.ulid,
      title: gallery.title,
      message: gallery.message,
      sessionDate: gallery.sessionDate,
      mode: gallery.mode,
      status: gallery.status,
      statusLabel: GalleryStatus.label(gallery.status),
      includedCount: gallery.includedCount,
      allowExtras: gallery.allowExtras,
      extraPriceCents: gallery.extraPriceCents,
      selectionDueAt: gallery.selectionDueAt,
      expiresAt: gallery.expiresAt,
      packageSource: gallery.packageSource,
      packageName: gallery.packageName,
      packagePriceCents: gallery.packagePriceCents,
      packageRefUlid,
      containsPatients: gallery.containsPatients,
      hasPin: gallery.pinEncrypted !== null,
      pinChangedAt: gallery.pinChangedAt,
      watermark: gallery.watermark,
      watermarkOnGrid: gallery.watermarkOnGrid,
      lockVersion: gallery.lockVersion,
      round: gallery.round,
      selectionVersion: gallery.selectionVersion,
      releaseVersion: gallery.releaseVersion,
      publishedAt: gallery.publishedAt,
      submittedAt: gallery.submittedAt,
      deliveredAt: gallery.deliveredAt,
      closedAt: gallery.closedAt,
      lastActivityAt: gallery.lastActivityAt,
    },
    client: { ulid: client.ulid, name: client.name, timeZone: displayTimezone(client.timezone) },
    folderUlid: folderRows[0]?.ulid ?? null,
    time: galleryTimeState({
      now,
      status: gallery.status,
      selectionDueAt: gallery.selectionDueAt,
      expiresAt: gallery.expiresAt,
      hasReleased: galleryHasReleased(gallery),
    }),
    items,
    reviewers: reviewerRows.map((reviewer) => ({
      ulid: reviewer.ulid,
      name: reviewer.name,
      email: reviewer.email,
      phone: reviewer.phone,
      role: reviewer.role,
      linkState: reviewerLinkState(reviewer),
      linkIssuedAt: reviewer.tokenIssuedAt,
      linkRevokedAt: reviewer.linkRevokedAt,
      firstOpenedAt: reviewer.firstOpenedAt,
      lastOpenedAt: reviewer.lastOpenedAt,
    })),
    proofs: { total: items.length, ready, pending, failed },
    selectedCount: selected.size,
    retention: {
      hold: gallery.retentionHold,
      line: retentionLineFor(gallery),
      rawPurged: gallery.rawPurgedAt !== null,
      deliveredPurged: gallery.deliveredPurgedAt !== null,
      notice: purgedNotice,
    },
    can: {
      manage: can(ctx, galleryPolicy, 'update', gallery),
      share: can(ctx, galleryPolicy, 'share', gallery),
      deliver: can(ctx, galleryPolicy, 'deliver', gallery),
      delete: can(ctx, galleryPolicy, 'delete', gallery),
      purge: can(ctx, galleryPolicy, 'purgeMedia', gallery),
    },
  };
}

export interface GalleryActivityEntry {
  kind: GalleryEventKind;
  label: string;
  at: Date;
  reviewerName: string | null;
  userName: string | null;
  details: Record<string, unknown> | null;
}

export interface GalleryReviewerSummary {
  ulid: string;
  name: string;
  role: GalleryReviewerRole;
  firstOpenedAt: Date | null;
  lastOpenedAt: Date | null;
  comments: number;
  suggestions: number;
}

/**
 * Aba "Atividade": a trilha da galeria, 50 por página (a mais recente primeiro), sem IP nem
 * navegador, e o resumo por pessoa (abriu quando, quantos pedidos e sugestões); a escolha é uma só
 * (a contagem vem junto).
 */
export async function getGalleryActivity(
  ctx: RequestContext,
  galleryUlid: string,
  options: { page?: unknown } = {},
): Promise<{
  entries: GalleryActivityEntry[];
  people: GalleryReviewerSummary[];
  selectedCount: number;
  page: number;
  totalPages: number;
}> {
  const { gallery } = await galleryForScreen(ctx, galleryUlid);
  const db = getDb();
  const scope = and(
    tenantScope(ctx, galleryEvents.clientId),
    eq(galleryEvents.galleryId, gallery.id),
  );
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(galleryEvents)
    .where(scope);
  const totalPages = totalPagesFor(total, GALLERY_ACTIVITY_PAGE_SIZE);
  const page = clampPage(options.page, totalPages);
  const events = await db
    .select({
      kind: galleryEvents.kind,
      at: galleryEvents.createdAt,
      details: galleryEvents.details,
      reviewerName: galleryReviewers.name,
      userName: users.name,
    })
    .from(galleryEvents)
    .leftJoin(galleryReviewers, eq(galleryReviewers.id, galleryEvents.reviewerId))
    .leftJoin(users, eq(users.id, galleryEvents.userId))
    .where(scope)
    .orderBy(desc(galleryEvents.createdAt), desc(galleryEvents.id))
    .limit(GALLERY_ACTIVITY_PAGE_SIZE)
    .offset((page - 1) * GALLERY_ACTIVITY_PAGE_SIZE);

  const people = await db
    .select({
      id: galleryReviewers.id,
      ulid: galleryReviewers.ulid,
      name: galleryReviewers.name,
      role: galleryReviewers.role,
      firstOpenedAt: galleryReviewers.firstOpenedAt,
      lastOpenedAt: galleryReviewers.lastOpenedAt,
    })
    .from(galleryReviewers)
    .where(eq(galleryReviewers.galleryId, gallery.id))
    .orderBy(asc(galleryReviewers.id));
  const commentCounts = new Map<number, number>();
  for (const row of await db
    .select({ reviewerId: galleryComments.reviewerId, total: count() })
    .from(galleryComments)
    .where(and(eq(galleryComments.galleryId, gallery.id), isNotNull(galleryComments.reviewerId)))
    .groupBy(galleryComments.reviewerId)) {
    if (row.reviewerId !== null) commentCounts.set(row.reviewerId, row.total);
  }
  const suggestionCounts = new Map<number, number>();
  for (const row of await db
    .select({ reviewerId: gallerySuggestions.reviewerId, total: count() })
    .from(gallerySuggestions)
    .where(eq(gallerySuggestions.galleryId, gallery.id))
    .groupBy(gallerySuggestions.reviewerId)) {
    suggestionCounts.set(row.reviewerId, row.total);
  }
  const [{ selected } = { selected: 0 }] = await db
    .select({ selected: sql<number>`count(*)::int` })
    .from(gallerySelectionItems)
    .where(eq(gallerySelectionItems.galleryId, gallery.id));

  return {
    entries: events.map((event) => ({
      kind: event.kind,
      label: GalleryEventKind.activityLabel(event.kind, event.details),
      at: event.at,
      reviewerName: event.reviewerName,
      userName: event.userName,
      details: event.details,
    })),
    people: people.map((person) => ({
      ulid: person.ulid,
      name: person.name,
      role: person.role,
      firstOpenedAt: person.firstOpenedAt,
      lastOpenedAt: person.lastOpenedAt,
      comments: commentCounts.get(person.id) ?? 0,
      suggestions: suggestionCounts.get(person.id) ?? 0,
    })),
    selectedCount: selected,
    page,
    totalPages,
  };
}

/** Modo da galeria em texto (para as listas). */
export function galleryModeLabel(mode: GalleryMode): string {
  return mode === GalleryMode.Delivery ? 'Só entrega' : 'Seleção e entrega';
}

// ---------------------------------------------------------------------------
// Aba "Escolha" (F.2.1-G)

export interface GallerySubmissionSummary {
  ulid: string;
  round: number;
  channel: GallerySubmissionChannel;
  submittedByName: string;
  submittedAt: Date;
  itemCount: number;
  includedCount: number | null;
  extraCount: number;
  extraTotalCents: number;
  extraUnitPriceCents: number | null;
  reason: string | null;
  reopenedAt: Date | null;
  reopenReason: string | null;
  extrasPaidAt: Date | null;
  extrasPaidByName: string | null;
  /**
   * Situação das extras desta rodada (ESPEC-FASE-5, G5-D20): lida do título ligado no financeiro
   * (`finance_entries.gallery_submission_id`); `extras_paid_at` só conta para a escolha antiga
   * marcada paga antes da cobrança ou coberta pelo crédito (`covered`).
   */
  extrasState: GalleryExtrasState;
  /** Dia do recebimento do título (`yyyy-mm-dd`), quando pago. */
  extrasPaidOn: string | null;
}

export interface GalleryCommentRow {
  ulid: string;
  itemUlid: string;
  itemNumber: number;
  itemFilename: string;
  authorName: string;
  /** Resposta da agência (a pessoa da equipe que escreveu). */
  fromAgency: boolean;
  shortcut: GalleryCommentShortcut | null;
  body: string | null;
  round: number;
  createdAt: Date;
  resolved: boolean;
}

export interface GallerySelectionScreen {
  /** As escolhas enviadas, da mais recente para a mais antiga (uma por rodada). */
  submissions: GallerySubmissionSummary[];
  /** Fotos na escolha agora (a compartilhada). */
  selectedCount: number;
  selectionVersion: number;
  comments: GalleryCommentRow[];
  /** Fotos da galeria (número e nome) para a colagem do "Registrar escolha pela agência". */
  itemCount: number;
}

/** Situação das extras de uma rodada pelo título ligado (G5-D20). */
function submissionExtrasState(
  submission: { extraCount: number; extrasPaidAt: Date | null },
  entry: {
    status: NonNullable<GalleryExtrasStateInput['entry']>['status'];
    paidCents: number | bigint;
    paidOn: string | null;
  } | null,
): { extrasState: GalleryExtrasState; extrasPaidOn: string | null } {
  const extrasState = galleryExtrasState({
    extraCount: submission.extraCount,
    extrasPaidAt: submission.extrasPaidAt,
    entry: entry === null ? null : { status: entry.status, paidCents: Number(entry.paidCents) },
  });
  return { extrasState, extrasPaidOn: extrasState === 'paid' ? (entry?.paidOn ?? null) : null };
}

/** Até onde a aba lista os pedidos de ajuste (os mais recentes primeiro dentro de cada foto). */
export const GALLERY_COMMENTS_LIMIT = 300;

/**
 * Aba "Escolha": as rodadas enviadas (com quem enviou, extras e se estão pagas), a escolha de
 * agora e os pedidos de ajuste com as respostas da agência. Agência (`viewActivity`); nada de IP,
 * navegador, e-mail ou token.
 */
export async function getGallerySelection(
  ctx: RequestContext,
  galleryUlid: string,
): Promise<GallerySelectionScreen> {
  const { gallery } = await galleryForScreen(ctx, galleryUlid);
  const db = getDb();
  const submissionRows = await db
    .select({ submission: gallerySubmissions, paidByName: users.name })
    .from(gallerySubmissions)
    .leftJoin(users, eq(users.id, gallerySubmissions.extrasPaidBy))
    .where(
      and(
        tenantScope(ctx, gallerySubmissions.clientId),
        eq(gallerySubmissions.galleryId, gallery.id),
      ),
    )
    .orderBy(desc(gallerySubmissions.round), desc(gallerySubmissions.id));
  // O título de cada rodada (G5-D20): só do mesmo cliente da galeria (A.9, tenancy do título).
  const extrasEntries = await db
    .select({
      submissionId: financeEntries.gallerySubmissionId,
      status: financeEntries.status,
      paidCents: financeEntries.paidCents,
      paidOn: financeEntries.paidOn,
    })
    .from(financeEntries)
    .where(
      and(eq(financeEntries.galleryId, gallery.id), eq(financeEntries.clientId, gallery.clientId)),
    );
  const entryBySubmission = new Map(
    extrasEntries
      .filter((entry) => entry.submissionId !== null)
      .map((entry) => [entry.submissionId as number, entry]),
  );
  const items = await db
    .select({
      id: galleryItems.id,
      ulid: galleryItems.ulid,
      filename: galleryItems.originalFilename,
      position: galleryItems.position,
    })
    .from(galleryItems)
    .where(and(tenantScope(ctx, galleryItems.clientId), eq(galleryItems.galleryId, gallery.id)))
    .orderBy(asc(galleryItems.position), asc(galleryItems.id));
  const numbers = new Map(items.map((item, index) => [item.id, index + 1]));
  const byId = new Map(items.map((item) => [item.id, item]));
  const commentRows = await db
    .select({
      comment: galleryComments,
      authorType: users.type,
    })
    .from(galleryComments)
    .leftJoin(users, eq(users.id, galleryComments.userId))
    .where(
      and(tenantScope(ctx, galleryComments.clientId), eq(galleryComments.galleryId, gallery.id)),
    )
    .orderBy(asc(galleryComments.createdAt), asc(galleryComments.id))
    .limit(GALLERY_COMMENTS_LIMIT);
  const [{ selected } = { selected: 0 }] = await db
    .select({ selected: count() })
    .from(gallerySelectionItems)
    .where(eq(gallerySelectionItems.galleryId, gallery.id));
  return {
    submissions: submissionRows.map(({ submission, paidByName }) => ({
      ulid: submission.ulid,
      round: submission.round,
      channel: submission.channel,
      submittedByName: submission.submittedByName,
      submittedAt: submission.submittedAt,
      itemCount: submission.itemCount,
      includedCount: submission.includedCountSnapshot,
      extraCount: submission.extraCount,
      extraTotalCents: submission.extraTotalCents,
      extraUnitPriceCents: submission.extraUnitPriceCents,
      reason: submission.reason,
      reopenedAt: submission.reopenedAt,
      reopenReason: submission.reopenReason,
      extrasPaidAt: submission.extrasPaidAt,
      extrasPaidByName: submission.extrasPaidAt === null ? null : paidByName,
      ...submissionExtrasState(submission, entryBySubmission.get(submission.id) ?? null),
    })),
    selectedCount: selected,
    selectionVersion: gallery.selectionVersion,
    comments: commentRows
      .map(({ comment, authorType }) => {
        const item = byId.get(comment.itemId);
        return item === undefined
          ? null
          : {
              ulid: comment.ulid,
              itemUlid: item.ulid,
              itemNumber: numbers.get(item.id) ?? 0,
              itemFilename: item.filename,
              authorName: comment.authorName,
              fromAgency: comment.reviewerId === null && authorType === UserType.Agency,
              shortcut: comment.shortcut,
              body: comment.body,
              round: comment.round,
              createdAt: comment.createdAt,
              resolved: comment.resolvedAt !== null,
            };
      })
      .filter((row): row is GalleryCommentRow => row !== null)
      .sort((a, b) => a.itemNumber - b.itemNumber || a.createdAt.getTime() - b.createdAt.getTime()),
    itemCount: items.length,
  };
}

/**
 * As fotos da galeria como a colagem do "Registrar escolha pela agência" precisa (número na
 * ordem da grade e nome do arquivo), para `parsePastedSelection`.
 */
export async function galleryPasteCandidates(
  ctx: RequestContext,
  galleryUlid: string,
): Promise<Array<{ ulid: string; number: number; filename: string }>> {
  const { gallery } = await galleryForScreen(ctx, galleryUlid);
  const items = await getDb()
    .select({ ulid: galleryItems.ulid, filename: galleryItems.originalFilename })
    .from(galleryItems)
    .where(and(tenantScope(ctx, galleryItems.clientId), eq(galleryItems.galleryId, gallery.id)))
    .orderBy(asc(galleryItems.position), asc(galleryItems.id));
  return items.map((item, index) => ({ ...item, number: index + 1 }));
}

// ---------------------------------------------------------------------------
// Aba "Entrega" (F.2.1-H)

export interface GalleryDeliveryItem {
  ulid: string;
  number: number;
  kind: GalleryItemKind;
  filename: string;
  selected: boolean;
  released: boolean;
  /** Nome do arquivo da editada (nulo sem editada). */
  finalFilename: string | null;
  hasExternalFinal: boolean;
}

export interface GalleryDeliveryScreen {
  items: GalleryDeliveryItem[];
  releasedCount: number;
  selectedCount: number;
  /** Escolhidas ainda não liberadas (o que "As escolhidas" acrescenta). */
  selectedUnreleased: number;
  /** Todas as ainda não liberadas (o que "Todas as fotos" acrescenta). */
  allUnreleased: number;
  /** As extras da última escolha estão pagas (ou ela não tem extras); sem escolha: `false`. */
  extrasPaid: boolean;
  /** Extras da última escolha sem pagamento marcado (0 quando não há). */
  unpaidExtras: number;
  lastSubmissionUlid: string | null;
  releaseVersion: number;
  includedCount: number | null;
  zip: {
    ulid: string;
    status: GalleryDownloadStatus;
    itemCount: number;
    sizeBytes: number | null;
    estimatedBytes: number;
    expiresAt: Date | null;
    errorMessage: string | null;
  } | null;
}

/**
 * Aba "Entrega": as fotos com a editada (ou o link do vídeo final), o que já foi liberado, as
 * contas que o "Liberar download" mostra antes de liberar (a regra das extras roda na tela com
 * `releaseCheck`, e de novo no caso de uso) e o .zip da liberação de agora. Agência.
 */
export async function getGalleryDelivery(
  ctx: RequestContext,
  galleryUlid: string,
): Promise<GalleryDeliveryScreen> {
  const { gallery } = await galleryForScreen(ctx, galleryUlid);
  const db = getDb();
  const rows = await db
    .select({ item: galleryItems, finalFilename: mediaAssets.filename })
    .from(galleryItems)
    .leftJoin(
      mediaAssets,
      and(
        eq(mediaAssets.id, galleryItems.finalMediaAssetId),
        eq(mediaAssets.clientId, galleryItems.clientId),
      ),
    )
    .where(and(tenantScope(ctx, galleryItems.clientId), eq(galleryItems.galleryId, gallery.id)))
    .orderBy(asc(galleryItems.position), asc(galleryItems.id));
  const selected = new Set(
    (
      await db
        .select({ itemId: gallerySelectionItems.itemId })
        .from(gallerySelectionItems)
        .where(eq(gallerySelectionItems.galleryId, gallery.id))
    ).map((row) => row.itemId),
  );
  // O pago vem do financeiro (G5-D20/D21), como em `releaseDownloads`: a situação do título da
  // última escolha (sem extras, cobertas pelo crédito ou pagas = não pede motivo).
  const last = await latestSubmissionExtras(db, gallery);
  const [zip] = await db
    .select()
    .from(galleryDownloads)
    .where(
      and(
        tenantScope(ctx, galleryDownloads.clientId),
        eq(galleryDownloads.galleryId, gallery.id),
        eq(galleryDownloads.releaseVersion, gallery.releaseVersion),
      ),
    )
    .orderBy(desc(galleryDownloads.id))
    .limit(1);
  const items = rows.map(({ item, finalFilename }, index) => ({
    ulid: item.ulid,
    number: index + 1,
    kind: item.kind,
    filename: item.originalFilename,
    selected: selected.has(item.id),
    released: item.releasedAt !== null,
    finalFilename: item.finalMediaAssetId === null ? null : (finalFilename ?? null),
    hasExternalFinal: item.externalFinalUrl !== null,
  }));
  const extrasPaid = last !== null && extrasSettled(last.state);
  return {
    items,
    releasedCount: items.filter((item) => item.released).length,
    selectedCount: selected.size,
    selectedUnreleased: items.filter((item) => item.selected && !item.released).length,
    allUnreleased: items.filter((item) => !item.released).length,
    extrasPaid,
    unpaidExtras: last !== null && !extrasPaid ? last.extraCount : 0,
    lastSubmissionUlid: last?.submissionUlid ?? null,
    releaseVersion: gallery.releaseVersion,
    includedCount: gallery.includedCount,
    zip:
      zip === undefined || zip.status === GalleryDownloadStatus.Expired
        ? null
        : {
            ulid: zip.ulid,
            status: zip.status,
            itemCount: zip.itemCount,
            sizeBytes: zip.sizeBytes,
            estimatedBytes: zip.estimatedBytes,
            expiresAt: zip.expiresAt,
            errorMessage: zip.errorMessage,
          },
  };
}

// ---------------------------------------------------------------------------
// Painel inicial: "Galerias pedindo ação" (A.18, F.5.3)

export interface GalleryDashboardRow {
  ulid: string;
  title: string;
  clientName: string;
  timeZone: string;
  status: GalleryStatus;
  selectionDueAt: Date | null;
  submittedAt: Date | null;
  lastActivityAt: Date | null;
}

export interface GalleryDashboardSummary {
  /** Escolhas recebidas, para entregar (situação "Escolha enviada"). */
  toDeliver: GalleryDashboardRow[];
  /** Abertas sem atividade há mais de 7 dias (desde a publicação, se ninguém mexeu). */
  stalled: GalleryDashboardRow[];
  /** Abertas com o prazo de escolha nos próximos 3 dias. */
  dueSoon: GalleryDashboardRow[];
}

/** Quantas galerias cada lista do bloco mostra. */
export const GALLERY_DASHBOARD_LIMIT = 5;

/**
 * Bloco "Galerias pedindo ação" do painel inicial (A.18): só quem abre a área (`viewAny`, da
 * agência); `null` para quem não abre (o bloco não aparece). Clientes alcançados (`tenantScope`),
 * sem os arquivados; até 5 por lista, as mais urgentes primeiro.
 */
export async function galleryDashboardSummary(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<GalleryDashboardSummary | null> {
  if (!isAgency(ctx) || !can(ctx, galleryPolicy, 'viewAny')) {
    return null;
  }
  const db = getDb();
  const base = () =>
    db
      .select({
        ulid: galleries.ulid,
        title: galleries.title,
        clientName: clients.name,
        clientTimezone: clients.timezone,
        status: galleries.status,
        selectionDueAt: galleries.selectionDueAt,
        submittedAt: galleries.submittedAt,
        lastActivityAt: galleries.lastActivityAt,
        publishedAt: galleries.publishedAt,
      })
      .from(galleries)
      .innerJoin(clients, eq(clients.id, galleries.clientId));
  const scope = and(tenantScope(ctx, galleries.clientId), isNull(clients.deletedAt));
  const stalledBefore = new Date(
    now.getTime() - GALLERY_LIMITS.stalledSelectionDays * 24 * 60 * 60 * 1000,
  );
  const dueUntil = new Date(now.getTime() + GALLERY_LIMITS.dueSoonDays * 24 * 60 * 60 * 1000);
  const [toDeliver, stalled, dueSoon] = await Promise.all([
    base()
      .where(and(scope, eq(galleries.status, GalleryStatus.Submitted)))
      .orderBy(asc(galleries.submittedAt), asc(galleries.id))
      .limit(GALLERY_DASHBOARD_LIMIT),
    base()
      .where(
        and(
          scope,
          eq(galleries.status, GalleryStatus.Open),
          lte(
            sql`coalesce(${galleries.lastActivityAt}, ${galleries.publishedAt}, ${galleries.createdAt})`,
            stalledBefore,
          ),
        ),
      )
      .orderBy(
        asc(
          sql`coalesce(${galleries.lastActivityAt}, ${galleries.publishedAt}, ${galleries.createdAt})`,
        ),
        asc(galleries.id),
      )
      .limit(GALLERY_DASHBOARD_LIMIT),
    base()
      .where(
        and(
          scope,
          eq(galleries.status, GalleryStatus.Open),
          gt(galleries.selectionDueAt, now),
          lte(galleries.selectionDueAt, dueUntil),
        ),
      )
      .orderBy(asc(galleries.selectionDueAt), asc(galleries.id))
      .limit(GALLERY_DASHBOARD_LIMIT),
  ]);
  const shape = (rows: typeof toDeliver): GalleryDashboardRow[] =>
    rows.map((row) => ({
      ulid: row.ulid,
      title: row.title,
      clientName: row.clientName,
      timeZone: displayTimezone(row.clientTimezone),
      status: row.status,
      selectionDueAt: row.selectionDueAt,
      submittedAt: row.submittedAt,
      lastActivityAt: row.lastActivityAt ?? row.publishedAt,
    }));
  return { toDeliver: shape(toDeliver), stalled: shape(stalled), dueSoon: shape(dueSoon) };
}
