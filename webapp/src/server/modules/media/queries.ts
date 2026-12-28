import 'server-only';
import { and, asc, count, desc, eq, inArray, isNull, like, type SQL, sql } from 'drizzle-orm';
import { clampPage, totalPagesFor } from '@/components/ui/pagination-logic';
import type { RequestContext } from '@/server/authz/context';
import { mediaAssetPolicy, mediaFolderPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { mediaAssets, mediaFolders } from '@/server/db/schema';
import { formatDateTime } from '@/server/lib/dates';
import { NotFoundError } from '@/server/lib/errors';
import { memoizePerRequestByQuery } from '@/server/lib/request-memo';
import { isUlid } from '@/server/lib/ulid';
import {
  byName,
  type ClientOption,
  displayTimezone,
  findClientByUlid,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { MediaProcessingStatus, type MediaSource } from '@/shared/enums';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import { type PatientFilter, parsePatientFilter } from '@/shared/rules/consents';
import {
  dimensionsLabel,
  durationLabel,
  humanSize,
  isImageMime,
  isVideoMime,
  MEDIA_PAGE_SIZE,
  type MediaTypeFilter,
  parseMediaSearch,
  parseMediaTypeFilter,
} from '@/shared/rules/media';
import {
  type LibraryPatientPermissions,
  libraryPatientContext,
  libraryPatientFacts,
  libraryPatientPermissions,
  type MediaPatientView,
  patientFilterCondition,
  presenceLabel,
} from '../consents/library';
import {
  canDeleteInClient,
  canManageFoldersInClient,
  canMoveInClient,
  canUploadToClient,
} from './access';
import { ACCENTED, escapeLike, foldForSearch, MEDIA_MESSAGES, UNACCENTED } from './rules';

/**
 * Leituras da biblioteca. Listas sempre pelo escopo de tenant **e** pelo
 * cliente aberto (MIDIA-186); registro por ULID carregado sem escopo, e a
 * policy responde 403 para cliente alheio (MIDIA-185).
 */

export type MediaAssetRow = typeof mediaAssets.$inferSelect;
export type MediaFolderRow = typeof mediaFolders.$inferSelect;

/** Mídia por ULID, sem escopo de tenant e sem as excluídas. Inexistente → 404. */
export async function findMediaAssetByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<MediaAssetRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(MEDIA_MESSAGES.assetNotFound);
  }
  const [asset] = await db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.ulid, ulid), isNull(mediaAssets.deletedAt)))
    .limit(1);
  if (asset === undefined) {
    throw new NotFoundError(MEDIA_MESSAGES.assetNotFound);
  }
  return asset;
}

/** Pasta por ULID, sem escopo de tenant. Inexistente → 404. */
export async function findMediaFolderByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<MediaFolderRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(MEDIA_MESSAGES.folderNotFound);
  }
  const [folder] = await db.select().from(mediaFolders).where(eq(mediaFolders.ulid, ulid)).limit(1);
  if (folder === undefined) {
    throw new NotFoundError(MEDIA_MESSAGES.folderNotFound);
  }
  return folder;
}

/**
 * Pasta escolhida na biblioteca de um cliente: pasta de cliente que o
 * usuário não alcança → 403 (policy); pasta de outro cliente que ele
 * alcança, ou inexistente → 404 ("não existe nesta biblioteca").
 */
export async function findFolderInClient(
  ctx: RequestContext,
  clientId: number,
  folderUlid: string,
  db: DbOrTx = getDb(),
): Promise<MediaFolderRow> {
  const folder = await findMediaFolderByUlid(folderUlid, db);
  assertCan(ctx, mediaFolderPolicy, 'view', folder);
  if (folder.clientId !== clientId) {
    throw new NotFoundError(MEDIA_MESSAGES.folderNotFound);
  }
  return folder;
}

/** O que a grade mostra de cada mídia (sem id inteiro, sem caminho no disco). */
export interface MediaAssetView {
  ulid: string;
  filename: string;
  mimeType: string | null;
  source: MediaSource;
  isVideo: boolean;
  isImage: boolean;
  sizeLabel: string;
  dimensionsLabel: string;
  durationLabel: string | null;
  processingStatus: MediaProcessingStatus;
  /** URL da miniatura autenticada, ou `null` quando não há o que mostrar ainda. */
  thumbUrl: string | null;
  previewUrl: string | null;
  /** Original (vídeo no player, download); `null` sem arquivo no servidor (mídia da nuvem). */
  originalUrl: string | null;
  downloadUrl: string | null;
  folderUlid: string | null;
  createdAt: string;
  /** Data do envio no fuso do cliente ("dd/MM/aaaa HH:mm"). */
  createdAtLabel: string;
}

export function toMediaAssetView(
  asset: MediaAssetRow,
  folderUlid: string | null = null,
  timeZone: string | null = null,
): MediaAssetView {
  const image = isImageMime(asset.mimeType);
  // Imagem pronta sem derivado (linha importada do Laravel, sempre `ready`):
  // a rota entrega o original. Enquanto o worker processa, nada (a grade
  // mostra "Processando…" em vez de baixar o original inteiro); se o worker
  // não leu o arquivo (`failed`), também nada: a grade mostra "Sem
  // miniatura" e o detalhe diz o que fazer, em vez de uma imagem quebrada.
  const fallbackToOriginal =
    image && asset.localPath !== null && asset.processingStatus === MediaProcessingStatus.Ready;
  const hasThumb = asset.localThumbPath !== null || fallbackToOriginal;
  const hasPreview = asset.localPreviewPath !== null || fallbackToOriginal;
  return {
    ulid: asset.ulid,
    filename: asset.filename,
    mimeType: asset.mimeType,
    source: asset.source,
    isVideo: isVideoMime(asset.mimeType),
    isImage: image,
    sizeLabel: humanSize(asset.sizeBytes),
    dimensionsLabel: dimensionsLabel(asset.width, asset.height),
    durationLabel: durationLabel(asset.durationMs),
    processingStatus: asset.processingStatus,
    thumbUrl: hasThumb ? MEDIA_ROUTES.file(asset.ulid, 'miniatura') : null,
    previewUrl: hasPreview ? MEDIA_ROUTES.file(asset.ulid, 'preview') : null,
    originalUrl: asset.localPath === null ? null : MEDIA_ROUTES.file(asset.ulid, 'original'),
    downloadUrl: asset.localPath === null ? null : MEDIA_ROUTES.download(asset.ulid),
    folderUlid,
    createdAt: asset.createdAt.toISOString(),
    createdAtLabel: formatDateTime(asset.createdAt, timeZone),
  };
}

export interface FolderView {
  ulid: string;
  name: string;
  /** "Pai / Filho" (para o seletor "Mover para"). */
  label: string;
  parentUlid: string | null;
}

/** Todas as pastas do cliente, com o caminho legível, por nome. */
export async function listClientFolders(
  ctx: RequestContext,
  clientId: number,
  db: DbOrTx = getDb(),
): Promise<FolderView[]> {
  const rows = await db
    .select({
      id: mediaFolders.id,
      ulid: mediaFolders.ulid,
      name: mediaFolders.name,
      parentId: mediaFolders.parentId,
    })
    .from(mediaFolders)
    .where(and(tenantScope(ctx, mediaFolders.clientId), eq(mediaFolders.clientId, clientId)))
    .orderBy(byName(mediaFolders.name), asc(mediaFolders.id));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const labelOf = (row: (typeof rows)[number], depth = 0): string => {
    const parent = row.parentId === null ? undefined : byId.get(row.parentId);
    return parent === undefined || depth > 20
      ? row.name
      : `${labelOf(parent, depth + 1)} / ${row.name}`;
  };
  return rows
    .map((row) => ({
      ulid: row.ulid,
      name: row.name,
      label: labelOf(row),
      parentUlid: row.parentId === null ? null : (byId.get(row.parentId)?.ulid ?? null),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR', { sensitivity: 'base' }));
}

/** Pastas da pasta atual (ou da raiz), com o caminho até ela. */
function folderNavigation(folders: FolderView[], current: string | null) {
  const byUlid = new Map(folders.map((folder) => [folder.ulid, folder]));
  const breadcrumb: Array<{ ulid: string; name: string }> = [];
  let cursor = current === null ? undefined : byUlid.get(current);
  let guard = 0;
  while (cursor !== undefined && guard++ < 50) {
    breadcrumb.unshift({ ulid: cursor.ulid, name: cursor.name });
    cursor = cursor.parentUlid === null ? undefined : byUlid.get(cursor.parentUlid);
  }
  const children = folders
    .filter((folder) => folder.parentUlid === current)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));
  return { breadcrumb, children };
}

/** Condição da busca por nome: sem diferenciar maiúsculas nem acentos, `%` e `_` literais. */
function searchCondition(search: string): SQL {
  const pattern = `%${escapeLike(foldForSearch(search))}%`;
  return sql`translate(lower(${mediaAssets.filename} collate "und-x-icu"), ${ACCENTED}, ${UNACCENTED}) like ${pattern}`;
}

function typeCondition(type: MediaTypeFilter): SQL | undefined {
  if (type === 'imagem') {
    return like(mediaAssets.mimeType, 'image/%');
  }
  if (type === 'video') {
    return like(mediaAssets.mimeType, 'video/%');
  }
  return undefined;
}

/** Mídia da grade da Biblioteca: a vista de sempre e a marcação de paciente (trilha C1). */
export type LibraryItemView = MediaAssetView & { patient: MediaPatientView };

export interface MediaLibraryPage {
  client: ClientOption;
  clientOptions: ClientOption[];
  filters: {
    search: string;
    type: MediaTypeFilter;
    folderUlid: string | null;
    /** Filtro "Paciente" (`?paciente=`, ESPEC-FASE-5 C.5; trilha C1). */
    patient: PatientFilter;
  };
  folder: { ulid: string; name: string } | null;
  breadcrumb: Array<{ ulid: string; name: string }>;
  /** Subpastas da pasta atual (na raiz, as pastas-raiz). */
  folders: Array<{ ulid: string; name: string }>;
  /** Todas as pastas do cliente (destinos de "Mover para"). */
  folderOptions: Array<{ ulid: string; label: string }>;
  items: LibraryItemView[];
  page: number;
  totalPages: number;
  totalItems: number;
  perPage: number;
  /** A biblioteca do cliente tem alguma mídia (para o estado vazio da busca). */
  libraryHasAssets: boolean;
  permissions: {
    canUpload: boolean;
    canDelete: boolean;
    canMove: boolean;
    canManageFolders: boolean;
  };
  /** Marcação de paciente: cliente da área médica (selo "Sem classificação") e o que se pode fazer. */
  patient: { medical: boolean; permissions: LibraryPatientPermissions };
}

export type MediaLibraryResult = { kind: 'no-client' } | ({ kind: 'library' } & MediaLibraryPage);

/**
 * `/painel/biblioteca` (MIDIA-029, MIDIA-030): `viewAny` em MediaAsset; o
 * cliente pelo `?cliente=` (sem ele, o primeiro por nome; de cliente que o
 * usuário não alcança → 403; inexistente → 404; sem nenhum cliente →
 * `no-client`). Lista só as mídias do cliente aberto, mais recentes
 * primeiro, 24 por página, com pasta, busca por trecho do nome e tipo.
 * Página além da última cai na última (MIDIA-397).
 */
export async function getMediaLibrary(
  ctx: RequestContext,
  params: Record<string, string | string[] | undefined>,
): Promise<MediaLibraryResult> {
  // A tela Biblioteca exige o módulo Biblioteca (ESPEC-FASE-5, P-D6).
  assertCan(ctx, mediaAssetPolicy, 'browse');
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const selection = await resolveClientSelection(ctx, first(params.cliente), 'required');
  if (selection.selected === null) {
    return { kind: 'no-client' };
  }
  const client = await findClientByUlid(selection.selected.ulid);
  const db = getDb();

  const search = parseMediaSearch(first(params.busca));
  const type = parseMediaTypeFilter(first(params.tipo));
  const folderParam = first(params.pasta);
  const folder =
    folderParam && folderParam !== ''
      ? await findFolderInClient(ctx, client.id, folderParam, db)
      : null;

  const conditions: SQL[] = [
    tenantScope(ctx, mediaAssets.clientId),
    eq(mediaAssets.clientId, client.id),
    isNull(mediaAssets.deletedAt),
  ];
  if (folder !== null) {
    conditions.push(eq(mediaAssets.folderId, folder.id));
  }
  if (search !== '') {
    conditions.push(searchCondition(search));
  }
  const byType = typeCondition(type);
  if (byType !== undefined) {
    conditions.push(byType);
  }
  const patientFilter = parsePatientFilter(first(params.paciente));
  const patientContext = await libraryPatientContext(client.id);
  const byPatient = patientFilterCondition(patientFilter, patientContext.today);
  if (byPatient !== undefined) {
    conditions.push(byPatient);
  }
  const where = and(...conditions);

  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(mediaAssets)
    .where(where);
  const totalPages = totalPagesFor(total, MEDIA_PAGE_SIZE);
  const page = clampPage(first(params.pagina), totalPages);

  const rows = await db
    .select({ asset: mediaAssets, folderUlid: mediaFolders.ulid })
    .from(mediaAssets)
    .leftJoin(mediaFolders, eq(mediaFolders.id, mediaAssets.folderId))
    .where(where)
    .orderBy(desc(mediaAssets.createdAt), desc(mediaAssets.id))
    .limit(MEDIA_PAGE_SIZE)
    .offset((page - 1) * MEDIA_PAGE_SIZE);

  let libraryHasAssets = total > 0;
  if (
    !libraryHasAssets &&
    (folder !== null || search !== '' || byType !== undefined || byPatient !== undefined)
  ) {
    const [any] = await db
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(
        and(
          tenantScope(ctx, mediaAssets.clientId),
          eq(mediaAssets.clientId, client.id),
          isNull(mediaAssets.deletedAt),
        ),
      )
      .limit(1);
    libraryHasAssets = any !== undefined;
  }

  const allFolders = await listClientFolders(ctx, client.id, db);
  const navigation = folderNavigation(allFolders, folder?.ulid ?? null);
  const patientFacts = await libraryPatientFacts(
    ctx,
    { id: client.id, ulid: client.ulid },
    rows.map((row) => ({ id: row.asset.id, patientPresence: row.asset.patientPresence })),
    patientContext,
  );

  return {
    kind: 'library',
    client: { ulid: client.ulid, name: client.name },
    clientOptions: selection.options,
    filters: { search, type, folderUlid: folder?.ulid ?? null, patient: patientFilter },
    folder: folder === null ? null : { ulid: folder.ulid, name: folder.name },
    breadcrumb: navigation.breadcrumb,
    folders: navigation.children.map(({ ulid, name }) => ({ ulid, name })),
    folderOptions: allFolders.map(({ ulid, label }) => ({ ulid, label })),
    items: rows.map((row) => ({
      ...toMediaAssetView(row.asset, row.folderUlid, displayTimezone(client.timezone)),
      patient: patientFacts.get(row.asset.id) ?? {
        presence: row.asset.patientPresence,
        presenceLabel: presenceLabel(row.asset.patientPresence),
        badge: null,
        missingConsent: false,
        linked: [],
      },
    })),
    page,
    totalPages,
    totalItems: total,
    perPage: MEDIA_PAGE_SIZE,
    libraryHasAssets,
    permissions: {
      canUpload: canUploadToClient(ctx, client.id),
      canDelete: canDeleteInClient(ctx, client.id),
      canMove: canMoveInClient(ctx, client.id),
      canManageFolders: canManageFoldersInClient(ctx, client.id),
    },
    patient: {
      medical: patientContext.medical,
      permissions: await libraryPatientPermissions(ctx, {
        id: client.id,
        ulid: client.ulid,
        archived: patientContext.client?.archived ?? false,
      }),
    },
  };
}

/** Mídias por ULID de um cliente (para as ações em lote), sem escopo; as excluídas ficam de fora. */
export async function findMediaAssetsByUlids(
  ulids: readonly string[],
  db: DbOrTx = getDb(),
): Promise<MediaAssetRow[]> {
  const valid = ulids.filter((ulid) => isUlid(ulid));
  if (valid.length === 0) {
    return [];
  }
  return db
    .select()
    .from(mediaAssets)
    .where(and(inArray(mediaAssets.ulid, valid), isNull(mediaAssets.deletedAt)));
}

/**
 * Mídias à espera do worker há mais de `olderThanMs` (a limpeza horária as
 * reenfileira). Roda no worker com `systemContext()`: o escopo é explícito.
 */
export async function listStalePendingAssets(
  ctx: RequestContext,
  olderThanMs: number,
  now: Date = new Date(),
  limit = 200,
): Promise<Array<{ id: number }>> {
  return getDb()
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .where(
      and(
        tenantScope(ctx, mediaAssets.clientId),
        eq(mediaAssets.processingStatus, MediaProcessingStatus.Pending),
        isNull(mediaAssets.deletedAt),
        sql`${mediaAssets.createdAt} <= ${new Date(now.getTime() - olderThanMs)}`,
      ),
    )
    .orderBy(asc(mediaAssets.id))
    .limit(limit);
}

/** Pode ver a mídia? (Para a entrega autenticada.) */
export function canViewAsset(ctx: RequestContext, asset: MediaAssetRow): boolean {
  return can(ctx, mediaAssetPolicy, 'view', asset);
}

/** A biblioteca uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadMediaLibrary = memoizePerRequestByQuery(getMediaLibrary);
