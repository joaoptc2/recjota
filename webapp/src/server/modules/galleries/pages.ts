import 'server-only';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { galleryPolicy, settingPolicy } from '@/server/authz/policies';
import { assertCan, can, isAgency } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import {
  memoizePerRequest,
  memoizePerRequestByQuery,
  type PageQuery,
} from '@/server/lib/request-memo';
import {
  type ClientOption,
  displayTimezone,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { activeCommercialTermsOfClients } from '@/server/modules/commercial/billing';
import { GalleryMode, GalleryStatus } from '@/shared/enums';
import {
  GALLERY_ROUTES,
  GALLERY_STATUS_BADGES,
  type GalleryStatusFilter,
  type GalleryTab,
  galleryActivityLabel,
  galleryDeadlineLabel,
  galleryItemsLabel,
  galleryTimeLabel,
  parseGalleryStatusFilter,
} from '@/shared/galleries-view';
import { addCalendarDays, localDateIn } from '@/shared/rules/agency-time';
import {
  CONTRACT_PACKAGE_PARAM,
  CONTRACT_PACKAGE_VALUE,
  type ContractGalleryFormValues,
  type ContractGalleryOffer,
  contractGalleryOffer,
  contractGalleryPackage,
} from '@/shared/rules/commercial/gallery-package';
import { BRASILIA_TIMEZONE, formatIn, localInputToUtc } from '@/shared/rules/datetime';
import {
  GALLERY_LIMITS,
  selectionCounterText,
  type WatermarkConfig,
} from '@/shared/rules/galleries';
import { getGallerySubmission } from './export';
import {
  type GalleryActivityEntry,
  type GalleryAdmin,
  type GalleryDeliveryScreen,
  type GalleryListRow,
  type GalleryReviewerSummary,
  type GallerySelectionScreen,
  galleryDashboardSummary,
  getGalleryActivity,
  getGalleryAdmin,
  getGalleryDelivery,
  getGallerySelection,
  listClientGalleries,
  listGalleries,
} from './queries';
import { readAgencyWatermarkDefault, readWatermarkLogo } from './watermark-settings';

/**
 * Leituras das páginas da agência nas galerias (G9): juntam as consultas de `queries.ts` e põem
 * os rótulos que a tela mostra (situação, prazo no fuso do cliente, contadores). As páginas só
 * apresentam. A autorização é a das consultas (policy, `tenantScope`); aqui só a área.
 */

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function assertAgencyGalleries(ctx: RequestContext): void {
  if (!isAgency(ctx) || !can(ctx, galleryPolicy, 'viewAny')) {
    throw new ForbiddenError();
  }
}

/** Linha da lista e da seção do cliente, já com os rótulos. */
export interface GalleryCardView {
  ulid: string;
  href: string;
  title: string;
  clientName: string;
  statusLabel: string;
  statusClasses: string;
  timeLabel: string | null;
  itemsLabel: string;
  selectionLabel: string | null;
  deadlineLabel: string | null;
  activityLabel: string | null;
  containsPatients: boolean;
  modeLabel: string;
}

function cardOf(row: GalleryListRow, now: Date): GalleryCardView {
  return {
    ulid: row.ulid,
    href: GALLERY_ROUTES.show(row.ulid),
    title: row.title,
    clientName: row.clientName,
    statusLabel: row.statusLabel,
    statusClasses: GALLERY_STATUS_BADGES[row.status],
    timeLabel: galleryTimeLabel(row.status, row.time),
    itemsLabel: galleryItemsLabel(row.itemCount),
    selectionLabel:
      row.mode === GalleryMode.Selection && row.status !== GalleryStatus.Draft
        ? selectionCounterText({
            selected: row.selectedCount,
            included: row.includedCount,
            allowExtras: true,
            priceCents: null,
          }).replace(/ · .*$/, '')
        : null,
    deadlineLabel: galleryDeadlineLabel({
      status: row.status,
      selectionDueAt: row.selectionDueAt,
      now,
      timeZone: row.timeZone,
    }),
    activityLabel: galleryActivityLabel(row.lastActivityAt, row.timeZone),
    containsPatients: row.containsPatients,
    modeLabel: row.mode === GalleryMode.Delivery ? 'Só entrega' : 'Seleção e entrega',
  };
}

// ---------------------------------------------------------------------------
// Lista

export interface GalleriesPage {
  rows: GalleryCardView[];
  page: number;
  totalPages: number;
  total: number;
  clientOptions: ClientOption[];
  client: ClientOption | null;
  status: GalleryStatusFilter | null;
  seesEveryClient: boolean;
  /** "Nova galeria" (com o cliente do filtro), para quem cria. */
  createHref: string | null;
  /** Algum filtro ligado (o estado vazio diz para limpar, não para criar). */
  filtered: boolean;
}

async function getGalleriesPage(
  ctx: RequestContext,
  query: PageQuery,
  now: Date = new Date(),
): Promise<GalleriesPage> {
  assertAgencyGalleries(ctx);
  const selection = await resolveClientSelection(ctx, first(query.cliente), 'optional');
  const status = parseGalleryStatusFilter(first(query.status));
  const list = await listGalleries(
    ctx,
    { clientUlid: selection.selected?.ulid ?? null, status, page: first(query.pagina) },
    now,
  );
  return {
    rows: list.rows.map((row) => cardOf(row, now)),
    page: list.page,
    totalPages: list.totalPages,
    total: list.total,
    clientOptions: selection.options,
    client: selection.selected,
    status,
    seesEveryClient: ctx.accessibleClientIds === 'all',
    createHref:
      selection.options.length > 0 && can(ctx, galleryPolicy, 'create')
        ? GALLERY_ROUTES.create(selection.selected?.ulid ?? null)
        : null,
    filtered: selection.selected !== null || status !== null,
  };
}

/** A lista uma vez por requisição (página e `generateMetadata`). */
export const loadGalleriesPage = memoizePerRequestByQuery((ctx, query) =>
  getGalleriesPage(ctx, query),
);

// ---------------------------------------------------------------------------
// Nova galeria

export interface NewGalleryPage {
  clientOptions: ClientOption[];
  selectedUlid: string | null;
  /** Fuso do cliente escolhido (as datas do formulário são nele). */
  timeZone: string;
  defaults: { dueLocal: string; expiresOn: string };
  /**
   * O combinado do contrato assinado de cada cliente do seletor (por ULID), para o atalho "Usar o
   * combinado do contrato: …" (passo C12). Só os clientes com `photosIncluded` aparecem.
   */
  contractOffers: Record<string, ContractGalleryOffer>;
  /** `?pacote=contrato` com o cliente escolhido: o formulário já abre com o combinado (sem JS). */
  contractPrefill: ContractGalleryFormValues | null;
}

/**
 * O combinado de cada cliente que a pessoa alcança (os ULIDs vêm do seletor, já no escopo; a
 * consulta repete `tenantScope`). Lê os termos por `activeCommercialTermsOfClients`, a versão em
 * lote de `activeCommercialTermsOfClient` (uma consulta para o seletor inteiro).
 */
async function contractOffersOf(
  ctx: RequestContext,
  clientUlids: readonly string[],
): Promise<Record<string, ContractGalleryOffer>> {
  if (clientUlids.length === 0) {
    return {};
  }
  const db = getDb();
  const rows = await db
    .select({ id: clients.id, ulid: clients.ulid })
    .from(clients)
    .where(
      and(
        inArray(clients.ulid, [...clientUlids]),
        tenantScope(ctx, clients.id),
        isNull(clients.deletedAt),
      ),
    );
  const terms = await activeCommercialTermsOfClients(
    db,
    rows.map((row) => row.id),
  );
  const offers: Record<string, ContractGalleryOffer> = {};
  for (const row of rows) {
    const active = terms.get(row.id);
    const pkg = active === undefined ? null : contractGalleryPackage(active.entitlements);
    if (pkg !== null) {
      offers[row.ulid] = contractGalleryOffer(pkg);
    }
  }
  return offers;
}

/**
 * Padrões da galeria nova (decisão G-D9): escolha em 7 dias, às 18:00 do cliente; disponível por
 * 90 dias. Pura, para o teste fixar.
 */
export function newGalleryDefaults(
  now: Date,
  timeZone: string,
): { dueLocal: string; expiresOn: string } {
  const today = localDateIn(now, timeZone);
  const dueDay = addCalendarDays(today, GALLERY_LIMITS.defaultSelectionDays);
  const due = localInputToUtc(`${dueDay}T18:00`, timeZone);
  return {
    dueLocal: due === null ? '' : formatIn(due, "yyyy-MM-dd'T'HH:mm", timeZone),
    expiresOn: addCalendarDays(today, GALLERY_LIMITS.defaultAvailabilityDays),
  };
}

async function getNewGalleryPage(
  ctx: RequestContext,
  query: PageQuery,
  now: Date = new Date(),
): Promise<NewGalleryPage> {
  assertCan(ctx, galleryPolicy, 'create');
  const selection = await resolveClientSelection(ctx, first(query.cliente), 'optional');
  const selectedUlid =
    selection.selected?.ulid ??
    (selection.options.length === 1 ? (selection.options[0]?.ulid ?? null) : null);
  let timeZone = BRASILIA_TIMEZONE;
  if (selectedUlid !== null) {
    const [row] = await getDb()
      .select({ timezone: clients.timezone })
      .from(clients)
      .where(
        and(
          eq(clients.ulid, selectedUlid),
          tenantScope(ctx, clients.id),
          isNull(clients.deletedAt),
        ),
      )
      .limit(1);
    timeZone = displayTimezone(row?.timezone ?? null);
  }
  const contractOffers = await contractOffersOf(
    ctx,
    selection.options.map((option) => option.ulid),
  );
  const wantsPackage = first(query[CONTRACT_PACKAGE_PARAM]) === CONTRACT_PACKAGE_VALUE;
  const selectedOffer = selectedUlid === null ? undefined : contractOffers[selectedUlid];
  return {
    clientOptions: selection.options,
    selectedUlid,
    timeZone,
    defaults: newGalleryDefaults(now, timeZone),
    contractOffers,
    contractPrefill: wantsPackage && selectedOffer !== undefined ? selectedOffer.values : null,
  };
}

export const loadNewGalleryPage = memoizePerRequestByQuery((ctx, query) =>
  getNewGalleryPage(ctx, query),
);

// ---------------------------------------------------------------------------
// Página da galeria

export interface GalleryHeaderView {
  statusLabel: string;
  statusClasses: string;
  timeLabel: string | null;
  deadlineLabel: string | null;
  /** "12 de 25 incluídas" (modo seleção, publicada). */
  counterLabel: string | null;
  itemsLabel: string;
  expiresLabel: string | null;
}

export interface GalleryPageData {
  admin: GalleryAdmin;
  header: GalleryHeaderView;
  /** Logo da marca d'água da agência (para escolher "Logo da agência" na marca). */
  watermarkLogo: { sha256: string } | null;
}

async function getGalleryPage(ctx: RequestContext, galleryUlid: string): Promise<GalleryPageData> {
  if (!isAgency(ctx)) {
    throw new ForbiddenError();
  }
  const now = new Date();
  const admin = await getGalleryAdmin(ctx, galleryUlid, now);
  const { gallery, client } = admin;
  const watermarkLogo = await readWatermarkLogo();
  return {
    admin,
    watermarkLogo,
    header: {
      statusLabel: gallery.statusLabel,
      statusClasses: GALLERY_STATUS_BADGES[gallery.status],
      timeLabel: galleryTimeLabel(gallery.status, admin.time),
      deadlineLabel: galleryDeadlineLabel({
        status: gallery.status,
        selectionDueAt: gallery.selectionDueAt,
        now,
        timeZone: client.timeZone,
      }),
      counterLabel:
        gallery.mode === GalleryMode.Selection && gallery.status !== GalleryStatus.Draft
          ? selectionCounterText({
              selected: admin.selectedCount,
              included: gallery.includedCount,
              allowExtras: gallery.allowExtras,
              priceCents: gallery.extraPriceCents,
            })
          : null,
      itemsLabel: galleryItemsLabel(admin.items.length),
      expiresLabel:
        gallery.expiresAt === null
          ? null
          : `Disponível até ${formatIn(gallery.expiresAt, 'dd/MM/yyyy', client.timeZone)}`,
    },
  };
}

/** A galeria uma vez por requisição (página e `generateMetadata`). */
export const loadGalleryPage = memoizePerRequest(getGalleryPage);

/** Dados da aba aberta (só a que aparece é lida). */
export type GalleryTabData =
  | { tab: 'escolha'; selection: GallerySelectionScreen }
  | { tab: 'entrega'; delivery: GalleryDeliveryScreen }
  | {
      tab: 'atividade';
      activity: {
        entries: GalleryActivityEntry[];
        people: GalleryReviewerSummary[];
        page: number;
        totalPages: number;
      };
    }
  | { tab: Exclude<GalleryTab, 'escolha' | 'entrega' | 'atividade'> };

export async function loadGalleryTab(
  ctx: RequestContext,
  galleryUlid: string,
  tab: GalleryTab,
  query: PageQuery,
): Promise<GalleryTabData> {
  if (tab === 'escolha') {
    return { tab, selection: await getGallerySelection(ctx, galleryUlid) };
  }
  if (tab === 'entrega') {
    return { tab, delivery: await getGalleryDelivery(ctx, galleryUlid) };
  }
  if (tab === 'atividade') {
    const activity = await getGalleryActivity(ctx, galleryUlid, { page: first(query.pagina) });
    return { tab, activity };
  }
  return { tab };
}

/** Comprovante de uma rodada (página imprimível). */
export const loadGalleryReceiptPage = (ctx: RequestContext, galleryUlid: string, round: string) =>
  getGallerySubmission(ctx, galleryUlid, /^\d{1,4}$/.test(round) ? Number(round) : Number.NaN);

// ---------------------------------------------------------------------------
// Página do cliente e painel inicial

export interface ClientGalleriesSection {
  rows: GalleryCardView[];
  createHref: string | null;
  listHref: string;
}

/** Seção "Galerias" da página do cliente (nula para quem não abre a área). */
export async function loadClientGalleriesSection(
  ctx: RequestContext,
  clientUlid: string,
): Promise<ClientGalleriesSection | null> {
  if (!isAgency(ctx) || !can(ctx, galleryPolicy, 'viewAny')) {
    return null;
  }
  const now = new Date();
  const rows = await listClientGalleries(ctx, clientUlid, now);
  return {
    rows: rows.map((row) => cardOf(row, now)),
    createHref: can(ctx, galleryPolicy, 'create') ? GALLERY_ROUTES.create(clientUlid) : null,
    listHref: GALLERY_ROUTES.list({ cliente: clientUlid }),
  };
}

export interface GalleryDashboardItem {
  ulid: string;
  href: string;
  title: string;
  clientName: string;
  detail: string;
}

export interface GalleryDashboardBlock {
  toDeliver: GalleryDashboardItem[];
  stalled: GalleryDashboardItem[];
  dueSoon: GalleryDashboardItem[];
  empty: boolean;
  listHref: string;
}

/** Bloco "Galerias pedindo ação" do painel inicial (nulo para quem não abre a área). */
export async function loadGalleryDashboardBlock(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<GalleryDashboardBlock | null> {
  const summary = await galleryDashboardSummary(ctx, now);
  if (summary === null) {
    return null;
  }
  const toDeliver = summary.toDeliver.map((row) => ({
    ulid: row.ulid,
    href: GALLERY_ROUTES.show(row.ulid, 'escolha'),
    title: row.title,
    clientName: row.clientName,
    detail:
      row.submittedAt === null
        ? 'Escolha recebida'
        : `Escolha recebida em ${formatIn(row.submittedAt, 'dd/MM', row.timeZone)}`,
  }));
  const stalled = summary.stalled.map((row) => ({
    ulid: row.ulid,
    href: GALLERY_ROUTES.show(row.ulid, 'atividade'),
    title: row.title,
    clientName: row.clientName,
    detail:
      row.lastActivityAt === null
        ? 'Sem atividade'
        : `Sem atividade desde ${formatIn(row.lastActivityAt, 'dd/MM', row.timeZone)}`,
  }));
  const dueSoon = summary.dueSoon.map((row) => ({
    ulid: row.ulid,
    href: GALLERY_ROUTES.show(row.ulid),
    title: row.title,
    clientName: row.clientName,
    detail:
      galleryDeadlineLabel({
        status: row.status,
        selectionDueAt: row.selectionDueAt,
        now,
        timeZone: row.timeZone,
      }) ?? 'Prazo próximo',
  }));
  return {
    toDeliver,
    stalled,
    dueSoon,
    empty: toDeliver.length + stalled.length + dueSoon.length === 0,
    listHref: GALLERY_ROUTES.list(),
  };
}

// ---------------------------------------------------------------------------
// Configurações › Galerias

export interface GalleryWatermarkSettings {
  watermark: WatermarkConfig;
  logo: { sha256: string } | null;
  logoUrl: string;
}

/** Marca padrão e logo da agência (só `settings.manage`; nulo para quem não gerencia). */
export async function loadGalleryWatermarkSettings(
  ctx: RequestContext,
): Promise<GalleryWatermarkSettings | null> {
  if (!can(ctx, settingPolicy, 'update', { clientId: null })) {
    return null;
  }
  const [watermark, logo] = await Promise.all([readAgencyWatermarkDefault(), readWatermarkLogo()]);
  return { watermark, logo, logoUrl: GALLERY_ROUTES.watermarkLogo };
}
