import 'server-only';
import { and, asc, desc, eq, gte, inArray, isNull, or, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { RequestContext } from '@/server/authz/context';
import {
  materialRequestItemPolicy,
  materialRequestPolicy,
  mediaAssetPolicy,
} from '@/server/authz/policies';
import { assertCan, can, isAgency, isClient } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import {
  clients,
  contentIdeas,
  materialRequestItems,
  materialRequests,
  mediaAssets,
  mediaFolders,
  users,
} from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import {
  memoizePerRequest,
  memoizePerRequestByQuery,
  type PageQuery,
} from '@/server/lib/request-memo';
import { isUlid } from '@/server/lib/ulid';
import {
  type ClientOption,
  displayTimezone,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { MaterialItemKind, MaterialItemStatus, MaterialRequestStatus } from '@/shared/enums';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import { formatDateTimeIn } from '@/shared/rules/datetime';
import {
  clientCanChangeItem,
  MATERIAL_DISPLAY_CLASSES,
  MATERIAL_DISPLAY_LABELS,
  MATERIAL_EMPTY_BY_FILTER,
  MATERIAL_FILTER_LABELS,
  MATERIAL_FILTERS,
  MATERIAL_ITEM_CLASSES,
  MATERIAL_MESSAGES,
  MATERIAL_ROUTES,
  MATERIAL_UPLOAD_LIMITS,
  type MaterialFileView,
  type MaterialFilter,
  type MaterialItemSnapshot,
  type MaterialItemView,
  type MaterialListRow,
  type MaterialRequestDisplay,
  matchesMaterialFilter,
  materialRequestDisplay,
  materialRequestFlags,
  type PortalMaterialListRow,
  parseMaterialFilter,
  portalItemStatusLabel,
  portalProgressLabel,
  reviewAllowed,
  shortDueLabel,
} from '@/shared/rules/material-requests';
import { isVideoMime } from '@/shared/rules/media';
import { canUploadToItem } from './actions/files';
import { itemRecord } from './actions/items';
import { clientSendersOf } from './recipients';
import {
  findMaterialRequestByUlid,
  type MaterialRequestItemRow,
  type MaterialRequestRow,
  type RequestWithClient,
} from './records';

/**
 * Leituras das telas dos pedidos de material (ESPEC-FASE-5, FA.5; trilha A2). A lista passa pelo
 * `tenantScope`; o detalhe carrega por ULID sem escopo e autoriza pela policy (outro cliente → 403,
 * ULID malformado ou inexistente → 404). O usuário do cliente nunca vê rascunho (policy `view`).
 */

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

/** Lista da agência: no máximo esta quantidade de pedidos (os mais recentes). */
const LIST_LIMIT = 300;
/** Portal: concluídos e cancelados aparecem por este tempo depois de fechados. */
const PORTAL_CLOSED_DAYS = 60;

const marker = alias(users, 'marker');
const uploader = alias(users, 'uploader');

interface ItemSummary extends MaterialItemSnapshot {
  requestId: number;
}

async function itemSummaries(requestIds: readonly number[]): Promise<Map<number, ItemSummary[]>> {
  const byRequest = new Map<number, ItemSummary[]>();
  if (requestIds.length === 0) {
    return byRequest;
  }
  const rows = await getDb()
    .select({
      requestId: materialRequestItems.requestId,
      kind: materialRequestItems.kind,
      required: materialRequestItems.required,
      status: materialRequestItems.status,
    })
    .from(materialRequestItems)
    .where(inArray(materialRequestItems.requestId, [...requestIds]));
  for (const row of rows) {
    const list = byRequest.get(row.requestId) ?? [];
    list.push(row);
    byRequest.set(row.requestId, list);
  }
  return byRequest;
}

function agencyProgressLabel(items: readonly MaterialItemSnapshot[]): string {
  if (items.length === 0) {
    return 'Sem itens';
  }
  const answered = items.filter((item) => item.status !== MaterialItemStatus.Pending).length;
  const toReview = items.filter(
    (item) =>
      item.status === MaterialItemStatus.Sent || item.status === MaterialItemStatus.Unavailable,
  ).length;
  const base = `${answered} de ${items.length} respondido${items.length === 1 ? '' : 's'}`;
  return toReview === 0 ? base : `${base} · ${toReview} para conferir`;
}

function statusFilterFor(filter: MaterialFilter): SQL | undefined {
  switch (filter) {
    case 'abertos':
      return inArray(materialRequests.status, [
        MaterialRequestStatus.Draft,
        MaterialRequestStatus.Open,
      ]);
    case 'para-conferir':
    case 'atrasados':
      return eq(materialRequests.status, MaterialRequestStatus.Open);
    case 'concluidos':
      return eq(materialRequests.status, MaterialRequestStatus.Completed);
    case 'todos':
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// Lista da agência

export interface MaterialRequestsPage {
  client: { ulid: string; name: string } | null;
  clientOptions: ClientOption[];
  seesEveryClient: boolean;
  filter: MaterialFilter;
  filters: Array<{ value: MaterialFilter; label: string; href: string; current: boolean }>;
  rows: MaterialListRow[];
  /** A lista foi cortada nos mais recentes. */
  truncated: boolean;
  empty: { title: string; body: string };
  createHref: string | null;
  clientSelectorKeep: Record<string, string>;
}

/** `/painel/pedidos`: `briefs.view` + módulo `briefings`, seletor de cliente e filtros. */
export async function getMaterialRequestsPage(
  ctx: RequestContext,
  params: PageQuery,
  now: Date = new Date(),
): Promise<MaterialRequestsPage> {
  if (!isAgency(ctx)) {
    throw new ForbiddenError();
  }
  assertCan(ctx, materialRequestPolicy, 'viewAny');
  const selection = await resolveClientSelection(ctx, first(params.cliente), 'optional');
  const filter = parseMaterialFilter(params.situacao);
  const chosen =
    selection.selected ?? (selection.options.length === 1 ? (selection.options[0] ?? null) : null);
  const hasClients = selection.options.length > 0;
  const db = getDb();

  let clientId: number | null = null;
  if (chosen !== null) {
    const [row] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.ulid, chosen.ulid), isNull(clients.deletedAt)))
      .limit(1);
    clientId = row?.id ?? null;
  }

  const requests = hasClients
    ? await db
        .select({
          request: materialRequests,
          clientName: clients.name,
          clientTimezone: clients.timezone,
        })
        .from(materialRequests)
        .innerJoin(clients, eq(clients.id, materialRequests.clientId))
        .where(
          and(
            tenantScope(ctx, materialRequests.clientId),
            isNull(clients.deletedAt),
            statusFilterFor(filter),
            clientId === null ? undefined : eq(materialRequests.clientId, clientId),
          ),
        )
        .orderBy(desc(materialRequests.createdAt), desc(materialRequests.id))
        .limit(LIST_LIMIT + 1)
    : [];
  const truncated = requests.length > LIST_LIMIT;
  const visible = requests.slice(0, LIST_LIMIT);
  const items = await itemSummaries(visible.map((row) => row.request.id));

  const rows: MaterialListRow[] = [];
  for (const { request, clientName, clientTimezone } of visible) {
    const list = items.get(request.id) ?? [];
    const flags = materialRequestFlags({
      status: request.status,
      dueOn: request.dueOn,
      items: list,
      now,
      timeZone: displayTimezone(clientTimezone),
    });
    if (!matchesMaterialFilter(filter, request.status, flags)) {
      continue;
    }
    const display = materialRequestDisplay(request.status, flags);
    rows.push({
      ulid: request.ulid,
      title: request.title,
      clientName,
      display,
      displayLabel: MATERIAL_DISPLAY_LABELS[display],
      displayClasses: MATERIAL_DISPLAY_CLASSES[display],
      progressLabel: agencyProgressLabel(list),
      dueLabel: request.dueOn === null ? null : `até ${shortDueLabel(request.dueOn)}`,
      overdue: flags.overdue,
      href: MATERIAL_ROUTES.show(request.ulid),
    });
  }

  const clientUlid = chosen?.ulid ?? null;
  return {
    client: chosen === null ? null : { ulid: chosen.ulid, name: chosen.name },
    clientOptions: selection.options,
    seesEveryClient: ctx.system === true || ctx.accessibleClientIds === 'all',
    filter,
    filters: MATERIAL_FILTERS.map((value) => ({
      value,
      label: MATERIAL_FILTER_LABELS[value],
      href: MATERIAL_ROUTES.list({ cliente: clientUlid, situacao: value }),
      current: value === filter,
    })),
    rows,
    truncated,
    empty: MATERIAL_EMPTY_BY_FILTER[filter],
    createHref:
      hasClients && can(ctx, materialRequestPolicy, 'create')
        ? MATERIAL_ROUTES.create(clientUlid)
        : null,
    clientSelectorKeep: filter === 'abertos' ? {} : { situacao: filter },
  };
}

// ---------------------------------------------------------------------------
// Novo pedido (e o rascunho no detalhe)

export interface MaterialFormValues {
  clientUlid: string | null;
  title: string;
  message: string;
  dueOn: string;
  contentIdea: { ulid: string; title: string } | null;
  items: Array<{ label: string; hint: string; kind: MaterialItemKind; required: boolean }>;
}

export interface NewMaterialRequestPage {
  clientOptions: ClientOption[];
  values: MaterialFormValues;
}

/** Tema da pauta pelo `?tema=` (só se for do cliente escolhido e o contexto alcançar). */
async function contentIdeaFor(
  ctx: RequestContext,
  ideaUlid: string | undefined,
  clientUlid: string | null,
): Promise<{ ulid: string; title: string } | null> {
  if (ideaUlid === undefined || clientUlid === null || !isUlid(ideaUlid)) {
    return null;
  }
  const [row] = await getDb()
    .select({ ulid: contentIdeas.ulid, title: contentIdeas.title })
    .from(contentIdeas)
    .innerJoin(clients, eq(clients.id, contentIdeas.clientId))
    .where(
      and(
        eq(contentIdeas.ulid, ideaUlid),
        eq(clients.ulid, clientUlid),
        tenantScope(ctx, contentIdeas.clientId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** `/painel/pedidos/novo`: agência com `briefs.manage`; `?cliente=` e `?tema=` sugerem. */
export async function getNewMaterialRequestPage(
  ctx: RequestContext,
  params: PageQuery,
): Promise<NewMaterialRequestPage> {
  assertCan(ctx, materialRequestPolicy, 'create');
  const selection = await resolveClientSelection(ctx, first(params.cliente), 'optional');
  const clientUlid =
    selection.selected?.ulid ??
    (selection.options.length === 1 ? (selection.options[0]?.ulid ?? null) : null);
  return {
    clientOptions: selection.options,
    values: {
      clientUlid,
      title: '',
      message: '',
      dueOn: '',
      contentIdea: await contentIdeaFor(ctx, first(params.tema), clientUlid),
      items: [],
    },
  };
}

// ---------------------------------------------------------------------------
// Detalhe (agência e portal)

interface FileRow {
  ulid: string;
  itemId: number | null;
  filename: string;
  mimeType: string | null;
  uploadedBy: number | null;
  uploaderName: string | null;
  createdAt: Date;
}

async function filesOfItems(itemIds: readonly number[]): Promise<Map<number, FileRow[]>> {
  const byItem = new Map<number, FileRow[]>();
  if (itemIds.length === 0) {
    return byItem;
  }
  const rows = await getDb()
    .select({
      ulid: mediaAssets.ulid,
      itemId: mediaAssets.materialRequestItemId,
      filename: mediaAssets.filename,
      mimeType: mediaAssets.mimeType,
      uploadedBy: mediaAssets.uploadedBy,
      uploaderName: uploader.name,
      createdAt: mediaAssets.createdAt,
    })
    .from(mediaAssets)
    .leftJoin(uploader, and(eq(uploader.id, mediaAssets.uploadedBy), isNull(uploader.deletedAt)))
    .where(
      and(inArray(mediaAssets.materialRequestItemId, [...itemIds]), isNull(mediaAssets.deletedAt)),
    )
    .orderBy(asc(mediaAssets.createdAt), asc(mediaAssets.id));
  for (const row of rows) {
    if (row.itemId === null) continue;
    const list = byItem.get(row.itemId) ?? [];
    list.push(row);
    byItem.set(row.itemId, list);
  }
  return byItem;
}

function whoWhen(
  prefix: string,
  name: string | null,
  when: Date | null,
  timeZone: string,
): string | null {
  if (when === null) {
    return null;
  }
  const at = formatDateTimeIn(when, timeZone);
  return name === null ? `${prefix} em ${at}` : `${prefix} por ${name} em ${at}`;
}

interface DetailItems {
  rows: Array<{ item: MaterialRequestItemRow; markerName: string | null }>;
  files: Map<number, FileRow[]>;
}

async function loadItems(requestId: number): Promise<DetailItems> {
  const rows = await getDb()
    .select({ item: materialRequestItems, markerName: marker.name })
    .from(materialRequestItems)
    .leftJoin(marker, and(eq(marker.id, materialRequestItems.markedBy), isNull(marker.deletedAt)))
    .where(eq(materialRequestItems.requestId, requestId))
    .orderBy(asc(materialRequestItems.position), asc(materialRequestItems.id));
  const files = await filesOfItems(rows.map((row) => row.item.id));
  return { rows, files };
}

function itemView(
  ctx: RequestContext,
  found: RequestWithClient,
  row: { item: MaterialRequestItemRow; markerName: string | null },
  files: readonly FileRow[],
  audience: 'agency' | 'portal',
): MaterialItemView {
  const { item } = row;
  const timeZone = displayTimezone(found.client.timezone);
  const pair = { request: found.request, item };
  const record = itemRecord(pair);
  const open = found.request.status === MaterialRequestStatus.Open && found.client.active;
  const changeable = open && clientCanChangeItem(item.status);
  const canReview = isAgency(ctx) && can(ctx, materialRequestItemPolicy, 'review', record);
  const uploadAllowed =
    changeable &&
    item.kind === MaterialItemKind.Media &&
    files.length < MATERIAL_UPLOAD_LIMITS.filesPerItem &&
    canUploadToItem(ctx, { ...found, item });
  const fileViews: MaterialFileView[] = files.map((file) => ({
    ulid: file.ulid,
    filename: file.filename,
    isVideo: isVideoMime(file.mimeType),
    thumbUrl: MEDIA_ROUTES.file(file.ulid, 'miniatura'),
    downloadUrl: MEDIA_ROUTES.download(file.ulid),
    uploadedLabel: whoWhen('Enviado', file.uploaderName, file.createdAt, timeZone) ?? 'Enviado',
    canRemove:
      found.request.status !== MaterialRequestStatus.Canceled &&
      clientCanChangeItem(item.status) &&
      (isAgency(ctx) || (ctx.user !== null && file.uploadedBy === ctx.user.id)) &&
      can(ctx, materialRequestItemPolicy, 'removeFile', record, { uploadedBy: file.uploadedBy }),
  }));
  return {
    ulid: item.ulid,
    label: item.label,
    hint: item.hint,
    kind: item.kind,
    kindLabel: MaterialItemKind.label(item.kind),
    required: item.required,
    status: item.status,
    statusLabel:
      audience === 'portal'
        ? portalItemStatusLabel(item.status)
        : MaterialItemStatus.label(item.status),
    statusClasses: MATERIAL_ITEM_CLASSES[item.status],
    responseText: item.responseText,
    clientNote: item.clientNote,
    agencyNote: item.agencyNote,
    markedLabel: whoWhen('Respondido', row.markerName, item.markedAt, timeZone),
    files: fileViews,
    filesLeft: Math.max(0, MATERIAL_UPLOAD_LIMITS.filesPerItem - files.length),
    uploadUrl: uploadAllowed ? MATERIAL_ROUTES.upload(found.client.ulid, item.ulid) : null,
    canMark:
      changeable &&
      item.status !== MaterialItemStatus.Accepted &&
      can(ctx, materialRequestItemPolicy, 'mark', record),
    review: {
      accept: open && canReview && reviewAllowed(item.status, 'accept'),
      redo: open && canReview && reviewAllowed(item.status, 'redo'),
      dismiss: open && canReview && reviewAllowed(item.status, 'dismiss'),
    },
    canRegisterOnBehalf: changeable && canReview,
  };
}

function snapshots(rows: DetailItems['rows']): MaterialItemSnapshot[] {
  return rows.map(({ item }) => ({
    kind: item.kind,
    required: item.required,
    status: item.status,
  }));
}

export interface MaterialRequestDetail {
  ulid: string;
  title: string;
  message: string | null;
  client: { ulid: string; name: string; active: boolean };
  status: MaterialRequestStatus;
  display: MaterialRequestDisplay;
  displayLabel: string;
  displayClasses: string;
  progressLabel: string;
  dueLabel: string | null;
  overdue: boolean;
  sentLabel: string | null;
  closedLabel: string | null;
  contentIdea: { ulid: string; title: string } | null;
  folderHref: string | null;
  recipients: string[];
  items: MaterialItemView[];
  can: { edit: boolean; send: boolean; cancel: boolean; complete: boolean };
  /** Rascunho que a pessoa pode editar: valores do formulário. */
  form: MaterialFormValues | null;
}

/** `/painel/pedidos/[ulid]`: a agência vê, confere e registra em nome do cliente. */
export async function getMaterialRequestDetail(
  ctx: RequestContext,
  ulid: string,
  now: Date = new Date(),
): Promise<MaterialRequestDetail> {
  if (!isAgency(ctx)) {
    throw new ForbiddenError();
  }
  const found = await findMaterialRequestByUlid(ulid);
  assertCan(ctx, materialRequestPolicy, 'view', found.request);
  const { request, client } = found;
  const timeZone = displayTimezone(client.timezone);
  const loaded = await loadItems(request.id);
  const list = snapshots(loaded.rows);
  const flags = materialRequestFlags({
    status: request.status,
    dueOn: request.dueOn,
    items: list,
    now,
    timeZone,
  });
  const display = materialRequestDisplay(request.status, flags);
  const manage = can(ctx, materialRequestPolicy, 'update', request) && client.active;
  const db = getDb();

  let contentIdea: { ulid: string; title: string } | null = null;
  if (request.contentIdeaId !== null) {
    const [idea] = await db
      .select({ ulid: contentIdeas.ulid, title: contentIdeas.title })
      .from(contentIdeas)
      .where(and(eq(contentIdeas.id, request.contentIdeaId), eq(contentIdeas.clientId, client.id)))
      .limit(1);
    contentIdea = idea ?? null;
  }
  let folderHref: string | null = null;
  if (request.folderId !== null && can(ctx, mediaAssetPolicy, 'browse')) {
    const [folder] = await db
      .select({ ulid: mediaFolders.ulid })
      .from(mediaFolders)
      .where(and(eq(mediaFolders.id, request.folderId), eq(mediaFolders.clientId, client.id)))
      .limit(1);
    folderHref =
      folder === undefined
        ? null
        : MEDIA_ROUTES.library({ cliente: client.ulid, pasta: folder.ulid });
  }
  const draft = request.status === MaterialRequestStatus.Draft;
  const open = request.status === MaterialRequestStatus.Open;
  const recipients =
    draft || open ? (await clientSendersOf(db, client.id)).map((person) => person.name) : [];

  return {
    ulid: request.ulid,
    title: request.title,
    message: request.message,
    client: { ulid: client.ulid, name: client.name, active: client.active },
    status: request.status,
    display,
    displayLabel: MATERIAL_DISPLAY_LABELS[display],
    displayClasses: MATERIAL_DISPLAY_CLASSES[display],
    progressLabel: agencyProgressLabel(list),
    dueLabel: request.dueOn === null ? null : `até ${shortDueLabel(request.dueOn)}`,
    overdue: flags.overdue,
    sentLabel:
      request.sentAt === null ? null : `Enviado em ${formatDateTimeIn(request.sentAt, timeZone)}`,
    closedLabel: closedLabel(request, timeZone),
    contentIdea,
    folderHref,
    recipients,
    items: loaded.rows.map((row) =>
      itemView(ctx, found, row, loaded.files.get(row.item.id) ?? [], 'agency'),
    ),
    can: {
      edit: manage && draft,
      send: manage && draft && can(ctx, materialRequestPolicy, 'send', request),
      cancel: manage && (draft || open),
      complete: manage && open,
    },
    form:
      manage && draft
        ? {
            clientUlid: client.ulid,
            title: request.title,
            message: request.message ?? '',
            dueOn: request.dueOn ?? '',
            contentIdea,
            items: loaded.rows.map(({ item }) => ({
              label: item.label,
              hint: item.hint ?? '',
              kind: item.kind,
              required: item.required,
            })),
          }
        : null,
  };
}

function closedLabel(request: MaterialRequestRow, timeZone: string): string | null {
  if (request.status === MaterialRequestStatus.Completed && request.completedAt !== null) {
    return `Concluído em ${formatDateTimeIn(request.completedAt, timeZone)}`;
  }
  if (request.status === MaterialRequestStatus.Canceled && request.canceledAt !== null) {
    return `Cancelado em ${formatDateTimeIn(request.canceledAt, timeZone)}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Portal

export interface PortalMaterialRequestsPage {
  rows: PortalMaterialListRow[];
  showsClient: boolean;
}

/** `/portal/pedidos`: os abertos primeiro; concluídos e cancelados por 60 dias. */
export async function getPortalMaterialRequests(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<PortalMaterialRequestsPage> {
  if (!isClient(ctx)) {
    throw new ForbiddenError();
  }
  assertCan(ctx, materialRequestPolicy, 'viewAny');
  const since = new Date(now.getTime() - PORTAL_CLOSED_DAYS * 24 * 60 * 60 * 1000);
  const requests = await getDb()
    .select({ request: materialRequests, clientName: clients.name })
    .from(materialRequests)
    .innerJoin(clients, eq(clients.id, materialRequests.clientId))
    .where(
      and(
        tenantScope(ctx, materialRequests.clientId),
        isNull(clients.deletedAt),
        or(
          eq(materialRequests.status, MaterialRequestStatus.Open),
          and(
            eq(materialRequests.status, MaterialRequestStatus.Completed),
            gte(materialRequests.completedAt, since),
          ),
          and(
            eq(materialRequests.status, MaterialRequestStatus.Canceled),
            gte(materialRequests.canceledAt, since),
          ),
        ),
      ),
    )
    .orderBy(desc(materialRequests.sentAt), desc(materialRequests.id))
    .limit(LIST_LIMIT);
  const visible = requests.filter(({ request }) =>
    can(ctx, materialRequestPolicy, 'view', request),
  );
  const items = await itemSummaries(visible.map(({ request }) => request.id));
  const rows = visible.map(({ request, clientName }): PortalMaterialListRow => {
    const list = items.get(request.id) ?? [];
    const open = request.status === MaterialRequestStatus.Open;
    const missing = list.filter((item) => item.status === MaterialItemStatus.Pending).length;
    return {
      ulid: request.ulid,
      title: request.title,
      clientName,
      open,
      statusLabel: open ? 'Aberto' : MaterialRequestStatus.label(request.status),
      statusClasses:
        MATERIAL_DISPLAY_CLASSES[
          open
            ? 'em_andamento'
            : request.status === MaterialRequestStatus.Completed
              ? 'concluido'
              : 'cancelado'
        ],
      progressLabel: open
        ? portalProgressLabel({ missing, total: list.length, dueOn: request.dueOn })
        : MaterialRequestStatus.label(request.status),
      href: MATERIAL_ROUTES.portalShow(request.ulid),
    };
  });
  rows.sort((a, b) => Number(b.open) - Number(a.open));
  return {
    rows,
    showsClient: new Set(visible.map(({ request }) => request.clientId)).size > 1,
  };
}

export interface PortalMaterialRequestDetail {
  ulid: string;
  title: string;
  message: string | null;
  clientName: string;
  status: MaterialRequestStatus;
  progressLabel: string;
  /** Faixa do topo quando o pedido não recebe mais envios. */
  notice: string | null;
  items: MaterialItemView[];
}

/** `/portal/pedidos/[ulid]`: o cliente envia arquivos, escreve e marca cada item. */
export async function getPortalMaterialRequest(
  ctx: RequestContext,
  ulid: string,
): Promise<PortalMaterialRequestDetail> {
  if (!isClient(ctx)) {
    throw new ForbiddenError();
  }
  const found = await findMaterialRequestByUlid(ulid);
  assertCan(ctx, materialRequestPolicy, 'view', found.request);
  const { request, client } = found;
  const loaded = await loadItems(request.id);
  const list = snapshots(loaded.rows);
  const missing = list.filter((item) => item.status === MaterialItemStatus.Pending).length;
  const notice =
    request.status === MaterialRequestStatus.Canceled
      ? MATERIAL_MESSAGES.canceled
      : request.status === MaterialRequestStatus.Completed
        ? 'A agência concluiu este pedido. Obrigado por mandar o material!'
        : null;
  return {
    ulid: request.ulid,
    title: request.title,
    message: request.message,
    clientName: client.name,
    status: request.status,
    progressLabel: portalProgressLabel({ missing, total: list.length, dueOn: request.dueOn }),
    notice,
    items: loaded.rows.map((row) =>
      itemView(ctx, found, row, loaded.files.get(row.item.id) ?? [], 'portal'),
    ),
  };
}

/** Leituras das páginas uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadMaterialRequestsPage = memoizePerRequestByQuery((ctx, query: PageQuery) =>
  getMaterialRequestsPage(ctx, query),
);
export const loadNewMaterialRequestPage = memoizePerRequestByQuery(getNewMaterialRequestPage);
export const loadMaterialRequestDetail = memoizePerRequest((ctx, ulid) =>
  getMaterialRequestDetail(ctx, ulid),
);
export const loadPortalMaterialRequest = memoizePerRequest(getPortalMaterialRequest);
