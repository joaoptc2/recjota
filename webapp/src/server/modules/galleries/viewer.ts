import 'server-only';
import { and, asc, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { type AnyPgColumn, alias } from 'drizzle-orm/pg-core';
import { RATE_LIMITS, rateLimitIp, throttle } from '@/server/auth/rate-limit';
import { getRequestMeta } from '@/server/auth/request-meta';
import {
  clientRestrictedContext,
  type RequestContext,
  requireContextUser,
} from '@/server/authz/context';
import { galleryPolicy } from '@/server/authz/policies';
import { allowsGlobally, assertCan, can, isClient } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import {
  clients,
  galleries,
  galleryComments,
  galleryDownloads,
  galleryItems,
  galleryReviewers,
  gallerySelectionItems,
  gallerySubmissions,
  gallerySuggestions,
  mediaAssets,
  users,
} from '@/server/db/schema';
import {
  describeWait,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ServiceUnavailableError,
} from '@/server/lib/errors';
import { displayTimezone } from '@/server/modules/clients/queries';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import {
  AppModule,
  GalleryCommentShortcut,
  GalleryDownloadStatus,
  GalleryItemKind,
  GalleryMode,
  GalleryPackageSource,
  GalleryReviewerRole,
  GalleryStatus,
  Permission,
} from '@/shared/enums';
import {
  GALLERY_ROUTES,
  GALLERY_STATUS_BADGES,
  GALLERY_VIEWER_PAGE_SIZE,
  GALLERY_VIEWER_PAGINATE_ABOVE,
  type GalleryViewerComment,
  type GalleryViewerData,
  type GalleryViewerFilter,
  type GalleryViewerItem,
  type GalleryViewerMode,
  type GalleryViewerZip,
  galleryUnavailableTitle,
  galleryViewerDueText,
  galleryViewerEyebrow,
  parseGalleryViewerFilter,
} from '@/shared/galleries-view';
import { formatIn } from '@/shared/rules/datetime';
import {
  formatFileSize,
  GALLERY_MESSAGES,
  galleryDeliverySource,
  galleryFirstName,
  galleryHasReleased,
  galleryTimeState,
  isSelectionLocked,
} from '@/shared/rules/galleries';
import { formatBrl } from '@/shared/rules/money';
import {
  deciderDisplayName,
  type GalleryClientRef,
  galleryAvailableUntilLabel,
  portalGalleryActor,
  resolveGalleryLink,
  unavailableMessage,
} from './access';
import { selectionSummaryOf } from './actions/selection';
import {
  assertClientActive,
  findGalleryByUlid,
  type GalleryReviewerRow,
  type GalleryRow,
} from './records';

/**
 * Leituras das telas de quem escolhe (G10; ESPEC-FASES-2-4 F.2.3, F.2.4, F.5.3 e F.6): a página
 * pública `/galeria/<token>` e o portal (`/portal/galerias`, a galeria, o cartão do "Seu painel").
 *
 * - **Nada técnico sai daqui:** só ULIDs dos itens (nunca o da mídia, caminho, hash, token, PIN
 *   ou id inteiro); das outras pessoas, só o primeiro nome; as URLs das imagens são as rotas
 *   com a sessão (cookie da pessoa no link; sessão + policy no portal).
 * - **Escopo:** o link é a credencial (consulta com `clientRestrictedContext` do cliente da
 *   galeria + o `gallery_id`); o portal usa o `RequestContext` do usuário e a policy (`view`,
 *   paciente só para quem decide).
 * - **Ordem e número:** a grade segue o número da foto (a ordem de entrada na galeria, o mesmo do
 *   CSV, do comprovante e do "Registrar escolha pela agência"): "Foto 37" é a 37ª da grade.
 * - **O GET não muda nada** (a abertura conta pela Server Action ou depois da hidratação), salvo
 *   o limite de 120 páginas a cada 10 min por IP; no portal, a primeira visita põe a pessoa em
 *   `gallery_reviewers` (`portalGalleryActor`, F.2.4).
 */

// ---------------------------------------------------------------------------
// Página pública

export type VisitorPageView =
  | { kind: 'throttled'; agencyName: string; title: string; message: string }
  | { kind: 'not_found'; agencyName: string }
  | {
      kind: 'unavailable';
      agencyName: string;
      state: 'revoked' | 'expired' | 'closed' | 'deadline_expired' | 'locked';
      title: string;
      message: string;
    }
  | {
      kind: 'enter';
      agencyName: string;
      needsPin: boolean;
      /** "Olá, Dra. Ana. Suas fotos estão prontas para escolher…" (só sem PIN). */
      welcome: string | null;
      pinPrompt: string;
      privacy: string;
    }
  | { kind: 'viewer'; data: GalleryViewerData };

export interface ViewerQuery {
  filtro?: string | string[];
  pagina?: string | string[];
}

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Limite do GET da página (120 a cada 10 min por IP): estourado ou Redis fora → tela própria. */
async function throttlePage(agencyName: string): Promise<VisitorPageView | null> {
  const meta = await getRequestMeta();
  try {
    await throttle(RATE_LIMITS.galleryPage, rateLimitIp(meta.ip));
    return null;
  } catch (error) {
    if (error instanceof RateLimitedError) {
      return {
        kind: 'throttled',
        agencyName,
        title: 'Muitas tentativas em pouco tempo',
        message: GALLERY_MESSAGES.rateLimited(describeWait(Math.max(1, error.retryAfterSeconds))),
      };
    }
    if (error instanceof ServiceUnavailableError) {
      return {
        kind: 'throttled',
        agencyName,
        title: 'Não conseguimos abrir a galeria agora',
        message:
          'Um serviço interno está fora do ar neste momento. Espere alguns minutos e abra o link de novo. Se continuar assim, fale com a agência.',
      };
    }
    throw error;
  }
}

/**
 * `/galeria/<token>`: o estado do link (inexistente → 404; revogado, vencido, encerrado, travado →
 * a tela com o próximo passo; sem sessão → entrada, com PIN quando a galeria pede) e, com a sessão
 * do cookie válida, a grade.
 */
export async function loadVisitorPage(
  token: string,
  query: ViewerQuery = {},
  now: Date = new Date(),
): Promise<VisitorPageView> {
  const branding = await getAgencyBranding();
  const agencyName = branding.name;
  const limited = await throttlePage(agencyName);
  if (limited !== null) {
    return limited;
  }
  const resolution = await resolveGalleryLink(token, { now });
  if (resolution.state === 'not_found') {
    return { kind: 'not_found', agencyName };
  }
  const timeZone = displayTimezone(resolution.client.timezone);
  if (resolution.state !== 'ok' && resolution.state !== 'needs_pin') {
    return {
      kind: 'unavailable',
      agencyName,
      state: resolution.state,
      title: galleryUnavailableTitle(resolution.state),
      message: unavailableMessage(resolution.state, {
        gallery: resolution.gallery,
        timeZone,
        agency: agencyName,
      }),
    };
  }
  if (!resolution.sessionValid) {
    const needsPin = resolution.gallery.pinEncrypted !== null;
    const firstName = galleryFirstName(resolution.reviewer.name);
    return {
      kind: 'enter',
      agencyName,
      needsPin,
      welcome: needsPin
        ? null
        : resolution.gallery.mode === GalleryMode.Delivery
          ? GALLERY_MESSAGES.welcomeDelivery(firstName)
          : GALLERY_MESSAGES.welcome(firstName),
      pinPrompt: GALLERY_MESSAGES.pinPrompt(agencyName),
      privacy: GALLERY_MESSAGES.privacyNotice(agencyName),
    };
  }
  const { reviewer, gallery, client } = resolution;
  return {
    kind: 'viewer',
    data: await buildViewerData({
      channel: 'link',
      scope: clientRestrictedContext(client.id),
      gallery,
      client,
      reviewer,
      role: reviewer.role,
      agencyName,
      baseHref: GALLERY_ROUTES.visitor(token),
      hasEmail: reviewer.email !== null,
      query,
      now,
    }),
  };
}

// ---------------------------------------------------------------------------
// Portal

export type PortalGalleryView =
  | { kind: 'viewer'; data: GalleryViewerData }
  | {
      kind: 'unavailable';
      agencyName: string;
      title: string;
      message: string;
      galleryTitle: string;
    };

/**
 * `/portal/galerias/<ulid>`: inexistente, rascunho ou cliente arquivado → 404; de outro cliente,
 * ou com paciente para quem só acompanha → 403 (policy); encerrada ou vencida → a tela com a data
 * e o próximo passo; no ar → a mesma grade do link (quem decide pela policy).
 */
export async function getPortalGallery(
  ctx: RequestContext,
  galleryUlid: string,
  query: ViewerQuery = {},
  now: Date = new Date(),
): Promise<PortalGalleryView> {
  requireContextUser(ctx);
  if (!isClient(ctx)) {
    throw new ForbiddenError();
  }
  const db = getDb();
  const found = await findGalleryByUlid(galleryUlid, db);
  const clientRow = await assertClientActive(db, found.clientId);
  // Rascunho é "em preparação": 404 (como o post em preparação no portal), antes da policy.
  if (!GalleryStatus.clientCanSee(found.status)) {
    throw new NotFoundError();
  }
  assertCan(ctx, galleryPolicy, 'view', found);
  const agencyName = (await getAgencyBranding()).name;
  const expired = found.expiresAt !== null && found.expiresAt.getTime() <= now.getTime();
  if (!GalleryStatus.isLive(found.status) || expired) {
    return {
      kind: 'unavailable',
      agencyName,
      galleryTitle: found.title,
      title: galleryUnavailableTitle(found.status === GalleryStatus.Closed ? 'closed' : 'expired'),
      message: GALLERY_MESSAGES.expired(
        galleryAvailableUntilLabel(found, displayTimezone(clientRow.timezone)),
        agencyName,
      ),
    };
  }
  // G5-D7: prazo vencido sem escolha enviada (e nada liberado) = "Este link expirou" no portal.
  if (
    found.mode === GalleryMode.Selection &&
    galleryTimeState({
      now,
      status: found.status,
      selectionDueAt: found.selectionDueAt,
      expiresAt: found.expiresAt,
      hasReleased: galleryHasReleased(found),
    }).linkExpired
  ) {
    return {
      kind: 'unavailable',
      agencyName,
      galleryTitle: found.title,
      title: galleryUnavailableTitle('deadline_expired'),
      message: unavailableMessage('deadline_expired', {
        gallery: found,
        timeZone: displayTimezone(clientRow.timezone),
        agency: agencyName,
      }),
    };
  }
  const actor = await portalGalleryActor(ctx, galleryUlid, now);
  return {
    kind: 'viewer',
    data: await buildViewerData({
      channel: 'portal',
      scope: ctx,
      gallery: actor.gallery,
      client: actor.client,
      reviewer: actor.reviewer,
      role: actor.role,
      agencyName,
      baseHref: GALLERY_ROUTES.portalShow(actor.gallery.ulid),
      hasEmail: actor.email !== null,
      query,
      now,
    }),
  };
}

/** Cartão da lista "Fotos" do portal. */
export interface PortalGalleryCard {
  ulid: string;
  href: string;
  title: string;
  clientName: string | null;
  statusLabel: string;
  /** Cor do selo (o texto já diz a situação; a cor só reforça). */
  statusClasses: string;
  /** "Prazo vencido", "Prazo encerrado" ou nulo. */
  timeLabel: string | null;
  /** "Escolha até sex., 15/01, 18:00" (só com a escolha aberta). */
  dueLabel: string | null;
  /** "12 de 25 incluídas" (galeria de seleção aberta ou enviada). */
  counterLabel: string | null;
  itemsLabel: string;
  /** A grade da primeira foto (com marca; nula sem prévia pronta). */
  coverUrl: string | null;
  live: boolean;
}

const PORTAL_STATUS_LABELS: Readonly<Record<GalleryStatus, string>> = Object.freeze({
  draft: 'Em preparação',
  open: 'Aguardando escolha',
  submitted: 'Escolha enviada',
  delivered: 'Fotos liberadas',
  closed: 'Encerrada',
});

/** Galerias que o usuário do cliente vê (publicadas; com paciente só para quem decide). */
async function visibleGalleries(ctx: RequestContext) {
  const decides = allowsGlobally(ctx, Permission.ApprovalsDecide, AppModule.Galerias);
  const rows = await getDb()
    .select({ gallery: galleries, clientName: clients.name, clientTimezone: clients.timezone })
    .from(galleries)
    .innerJoin(clients, eq(clients.id, galleries.clientId))
    .where(
      and(
        tenantScope(ctx, galleries.clientId),
        ne(galleries.status, GalleryStatus.Draft),
        sql`${clients.deletedAt} is null`,
        decides ? undefined : eq(galleries.containsPatients, false),
      ),
    )
    .orderBy(
      desc(sql`coalesce(${galleries.publishedAt}, ${galleries.createdAt})`),
      desc(galleries.id),
    );
  // A policy confere cada uma (paciente por cliente, se a pessoa decide em um e não em outro).
  return rows.filter((row) => can(ctx, galleryPolicy, 'view', row.gallery));
}

/** Contagem de itens, escolhidas e a primeira foto com grade de cada galeria. */
async function galleryCardStats(ctx: RequestContext, galleryIds: readonly number[]) {
  const stats = new Map<
    number,
    { items: number; selected: number; coverItemUlid: string | null }
  >();
  if (galleryIds.length === 0) {
    return stats;
  }
  const db = getDb();
  const [itemRows, selectedRows, coverRows] = await Promise.all([
    db
      .select({ galleryId: galleryItems.galleryId, total: sql<number>`count(*)::int` })
      .from(galleryItems)
      .where(
        and(
          tenantScope(ctx, galleryItems.clientId),
          inArray(galleryItems.galleryId, [...galleryIds]),
        ),
      )
      .groupBy(galleryItems.galleryId),
    db
      .select({
        galleryId: gallerySelectionItems.galleryId,
        total: sql<number>`count(*)::int`,
      })
      .from(gallerySelectionItems)
      .where(
        and(
          tenantScope(ctx, gallerySelectionItems.clientId),
          inArray(gallerySelectionItems.galleryId, [...galleryIds]),
        ),
      )
      .groupBy(gallerySelectionItems.galleryId),
    db
      .selectDistinctOn([galleryItems.galleryId], {
        galleryId: galleryItems.galleryId,
        ulid: galleryItems.ulid,
      })
      .from(galleryItems)
      .where(
        and(
          tenantScope(ctx, galleryItems.clientId),
          inArray(galleryItems.galleryId, [...galleryIds]),
          isNotNull(galleryItems.gridPath),
        ),
      )
      .orderBy(galleryItems.galleryId, desc(galleryItems.highlighted), asc(galleryItems.position)),
  ]);
  for (const id of galleryIds) {
    stats.set(id, { items: 0, selected: 0, coverItemUlid: null });
  }
  for (const row of itemRows) {
    const entry = stats.get(row.galleryId);
    if (entry) entry.items = Number(row.total);
  }
  for (const row of selectedRows) {
    const entry = stats.get(row.galleryId);
    if (entry) entry.selected = Number(row.total);
  }
  for (const row of coverRows) {
    const entry = stats.get(row.galleryId);
    if (entry) entry.coverItemUlid = row.ulid;
  }
  return stats;
}

function portalCard(
  row: { gallery: GalleryRow; clientName: string; clientTimezone: string | null },
  stats: { items: number; selected: number; coverItemUlid: string | null },
  showClient: boolean,
  now: Date,
  agencyName: string,
): PortalGalleryCard {
  const { gallery } = row;
  const timeZone = displayTimezone(row.clientTimezone);
  const expired = gallery.expiresAt !== null && gallery.expiresAt.getTime() <= now.getTime();
  const live = GalleryStatus.isLive(gallery.status) && !expired;
  const open = gallery.status === GalleryStatus.Open && live;
  const deadlinePassed =
    open && gallery.selectionDueAt !== null && gallery.selectionDueAt.getTime() <= now.getTime();
  const selectionGallery = gallery.mode === GalleryMode.Selection;
  return {
    ulid: gallery.ulid,
    href: GALLERY_ROUTES.portalShow(gallery.ulid),
    title: gallery.title,
    clientName: showClient ? row.clientName : null,
    statusLabel: expired ? PORTAL_STATUS_LABELS.closed : PORTAL_STATUS_LABELS[gallery.status],
    statusClasses: expired ? GALLERY_STATUS_BADGES.closed : GALLERY_STATUS_BADGES[gallery.status],
    // G5-D7: "Prazo encerrado em 15/01 · Fale com a {agência}" (o link expirou; nada foi apagado).
    timeLabel:
      expired || !deadlinePassed || !selectionGallery || gallery.selectionDueAt === null
        ? null
        : GALLERY_MESSAGES.portalDeadlineCard(
            formatIn(gallery.selectionDueAt, 'dd/MM', timeZone),
            agencyName,
          ),
    dueLabel:
      open && !deadlinePassed && gallery.selectionDueAt !== null
        ? `Escolha até ${galleryViewerDueText(gallery.selectionDueAt, timeZone)}`
        : null,
    counterLabel:
      selectionGallery &&
      live &&
      (gallery.status === GalleryStatus.Open || gallery.status === GalleryStatus.Submitted)
        ? selectionSummaryOf(gallery, stats.selected, false).counterText
        : null,
    itemsLabel: stats.items === 1 ? '1 foto' : `${stats.items.toLocaleString('pt-BR')} fotos`,
    coverUrl:
      live && stats.coverItemUlid !== null
        ? GALLERY_ROUTES.itemFile(stats.coverItemUlid, 'grade')
        : null,
    live,
  };
}

/** `/portal/galerias`: as galerias publicadas do cliente (cartões com capa, situação e prazo). */
export async function listPortalGalleries(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<{ cards: PortalGalleryCard[]; agencyName: string }> {
  if (!can(ctx, galleryPolicy, 'viewAny')) {
    throw new ForbiddenError();
  }
  const rows = await visibleGalleries(ctx);
  const stats = await galleryCardStats(
    ctx,
    rows.map((row) => row.gallery.id),
  );
  const showClient = new Set(rows.map((row) => row.gallery.clientId)).size > 1;
  const agencyName = (await getAgencyBranding()).name;
  return {
    agencyName,
    cards: rows.map((row) =>
      portalCard(
        row,
        stats.get(row.gallery.id) ?? { items: 0, selected: 0, coverItemUlid: null },
        showClient,
        now,
        agencyName,
      ),
    ),
  };
}

export interface PortalPendingGalleries {
  /** "Fotos esperando sua escolha" (quem decide) ou "Fotos esperando a escolha" (quem sugere). */
  title: string;
  hint: string;
  cards: PortalGalleryCard[];
}

/**
 * Cartão "Fotos esperando sua escolha" do "Seu painel" (A.18, F.2.4): galerias de seleção abertas,
 * no ar e sem trava de prazo. Quem decide vê "sua escolha"; quem só sugere, "a escolha" (como as
 * aprovações, APROVACAO-331). Sem galeria pendente (ou sem `galleries.view`) → `null`.
 */
export async function portalPendingGalleries(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<PortalPendingGalleries | null> {
  if (!can(ctx, galleryPolicy, 'viewAny')) {
    return null;
  }
  const rows = (await visibleGalleries(ctx)).filter(
    ({ gallery }) =>
      gallery.status === GalleryStatus.Open &&
      gallery.mode === GalleryMode.Selection &&
      (gallery.expiresAt === null || gallery.expiresAt.getTime() > now.getTime()) &&
      !isSelectionLocked({
        now,
        status: gallery.status,
        selectionDueAt: gallery.selectionDueAt,
        expiresAt: gallery.expiresAt,
      }),
  );
  if (rows.length === 0) {
    return null;
  }
  const stats = await galleryCardStats(
    ctx,
    rows.map((row) => row.gallery.id),
  );
  const showClient = new Set(rows.map((row) => row.gallery.clientId)).size > 1;
  const decides = allowsGlobally(ctx, Permission.ApprovalsDecide, AppModule.Galerias);
  const count = rows.length;
  const agencyName = (await getAgencyBranding()).name;
  return {
    title: decides ? 'Fotos esperando sua escolha' : 'Fotos esperando a escolha',
    hint: decides
      ? `${count === 1 ? 'Uma galeria espera' : `${count} galerias esperam`} você escolher as fotos.`
      : 'Você pode sugerir fotos e pedir ajustes; quem decide envia a escolha.',
    cards: rows.map((row) =>
      portalCard(
        row,
        stats.get(row.gallery.id) ?? { items: 0, selected: 0, coverItemUlid: null },
        showClient,
        now,
        agencyName,
      ),
    ),
  };
}

// ---------------------------------------------------------------------------
// A grade (link e portal)

interface BuildInput {
  channel: 'link' | 'portal';
  scope: RequestContext;
  gallery: GalleryRow;
  client: GalleryClientRef;
  reviewer: GalleryReviewerRow;
  role: GalleryReviewerRole;
  agencyName: string;
  baseHref: string;
  hasEmail: boolean;
  query: ViewerQuery;
  now: Date;
}

function viewerMode(gallery: GalleryRow, now: Date): GalleryViewerMode {
  if (gallery.status === GalleryStatus.Delivered) {
    return 'delivered';
  }
  if (gallery.status === GalleryStatus.Submitted) {
    return 'submitted';
  }
  return isSelectionLocked({
    now,
    status: gallery.status,
    selectionDueAt: gallery.selectionDueAt,
    expiresAt: gallery.expiresAt,
  })
    ? 'locked'
    : 'selecting';
}

function commentText(row: {
  shortcut: GalleryCommentShortcut | null;
  body: string | null;
}): string {
  const shortcut = row.shortcut === null ? null : GalleryCommentShortcut.label(row.shortcut);
  if (shortcut !== null && row.body !== null) {
    return `${shortcut}: ${row.body}`;
  }
  return shortcut ?? row.body ?? '';
}

async function buildViewerData(input: BuildInput): Promise<GalleryViewerData> {
  const { gallery, scope, reviewer, role, channel, now } = input;
  const timeZone = displayTimezone(input.client.timezone);
  const db = getDb();
  const inGallery = (table: { clientId: AnyPgColumn; galleryId: AnyPgColumn }) =>
    and(
      tenantScope(scope, table.clientId),
      eq(table.galleryId, gallery.id),
      eq(table.clientId, gallery.clientId),
    );
  const commentUser = alias(users, 'comment_user');
  const finalAsset = alias(mediaAssets, 'final_asset');
  const [itemRows, selectedRows, suggestionRows, commentRows, lastSubmission, zipRows] =
    await Promise.all([
      db
        .select({
          id: galleryItems.id,
          ulid: galleryItems.ulid,
          kind: galleryItems.kind,
          filename: galleryItems.originalFilename,
          position: galleryItems.position,
          highlighted: galleryItems.highlighted,
          proofPath: galleryItems.proofPath,
          gridPath: galleryItems.gridPath,
          releasedAt: galleryItems.releasedAt,
          externalFinalUrl: galleryItems.externalFinalUrl,
          hasValidFinal: sql<boolean>`(${finalAsset.id} is not null and ${finalAsset.deletedAt} is null)`,
          size: sql<number>`coalesce(case when ${finalAsset.deletedAt} is null then ${finalAsset.sizeBytes} end, case when ${mediaAssets.deletedAt} is null then ${mediaAssets.sizeBytes} end, 0)`.mapWith(
            Number,
          ),
        })
        .from(galleryItems)
        .innerJoin(mediaAssets, eq(mediaAssets.id, galleryItems.mediaAssetId))
        .leftJoin(
          finalAsset,
          and(
            eq(finalAsset.id, galleryItems.finalMediaAssetId),
            eq(finalAsset.clientId, galleryItems.clientId),
          ),
        )
        .where(inGallery(galleryItems))
        .orderBy(asc(galleryItems.position), asc(galleryItems.id)),
      db
        .select({ itemId: gallerySelectionItems.itemId })
        .from(gallerySelectionItems)
        .where(inGallery(gallerySelectionItems)),
      db
        .select({
          itemId: gallerySuggestions.itemId,
          reviewerId: gallerySuggestions.reviewerId,
          name: galleryReviewers.name,
        })
        .from(gallerySuggestions)
        .innerJoin(galleryReviewers, eq(galleryReviewers.id, gallerySuggestions.reviewerId))
        .where(inGallery(gallerySuggestions))
        .orderBy(asc(gallerySuggestions.id)),
      db
        .select({
          ulid: galleryComments.ulid,
          itemId: galleryComments.itemId,
          authorName: galleryComments.authorName,
          shortcut: galleryComments.shortcut,
          body: galleryComments.body,
          round: galleryComments.round,
          createdAt: galleryComments.createdAt,
          reviewerId: galleryComments.reviewerId,
          userType: commentUser.type,
        })
        .from(galleryComments)
        .leftJoin(commentUser, eq(commentUser.id, galleryComments.userId))
        .where(inGallery(galleryComments))
        .orderBy(asc(galleryComments.createdAt), asc(galleryComments.id)),
      db
        .select({
          round: gallerySubmissions.round,
          reviewerId: gallerySubmissions.reviewerId,
          name: gallerySubmissions.submittedByName,
          at: gallerySubmissions.submittedAt,
          reopenReason: gallerySubmissions.reopenReason,
        })
        .from(gallerySubmissions)
        .where(inGallery(gallerySubmissions))
        .orderBy(desc(gallerySubmissions.round))
        .limit(1),
      db
        .select({
          ulid: galleryDownloads.ulid,
          status: galleryDownloads.status,
          expiresAt: galleryDownloads.expiresAt,
        })
        .from(galleryDownloads)
        .where(
          and(
            inGallery(galleryDownloads),
            eq(galleryDownloads.releaseVersion, gallery.releaseVersion),
          ),
        )
        .orderBy(desc(galleryDownloads.id))
        .limit(1),
    ]);

  const selected = new Set(selectedRows.map((row) => row.itemId));
  const suggestions = new Map<number, Array<{ reviewerId: number; name: string }>>();
  for (const row of suggestionRows) {
    const list = suggestions.get(row.itemId) ?? [];
    list.push({ reviewerId: row.reviewerId, name: row.name });
    suggestions.set(row.itemId, list);
  }
  const comments = new Map<number, GalleryViewerComment[]>();
  let roundComments = 0;
  for (const row of commentRows) {
    const fromAgency = row.reviewerId === null && row.userType === 'agency';
    const list = comments.get(row.itemId) ?? [];
    list.push({
      ulid: row.ulid,
      author: fromAgency
        ? input.agencyName
        : row.reviewerId === reviewer.id
          ? 'Você'
          : (galleryFirstName(row.authorName) ?? 'Alguém'),
      text: commentText(row),
      fromAgency,
      dateLabel: formatIn(row.createdAt, "dd/MM 'às' HH:mm", timeZone),
    });
    comments.set(row.itemId, list);
    if (!fromAgency && row.round === gallery.round) {
      roundComments++;
    }
  }

  const decider = role === GalleryReviewerRole.Decider;
  const selectionGallery = gallery.mode === GalleryMode.Selection;
  const mode = viewerMode(gallery, now);
  const media = (itemUlid: string, variant: 'grade' | 'prova') =>
    channel === 'link'
      ? GALLERY_ROUTES.visitorMedia(reviewer.ulid, itemUlid, variant)
      : GALLERY_ROUTES.itemFile(itemUlid, variant);
  const download = (itemUlid: string) =>
    channel === 'link'
      ? GALLERY_ROUTES.visitorDownload(reviewer.ulid, itemUlid)
      : GALLERY_ROUTES.itemFile(itemUlid, 'arquivo');

  let releasedCount = 0;
  let releasedBytes = 0;
  // Vídeo entregue pelo link do master: baixa pelo próprio botão, fora do .zip (revisão G13-03).
  let linkOnlyCount = 0;
  const allItems: GalleryViewerItem[] = itemRows.map((row, index) => {
    const isVideo = row.kind === GalleryItemKind.Video;
    const hasProof = isVideo || row.proofPath !== null;
    const hasGrid = isVideo || row.gridPath !== null;
    const released = row.releasedAt !== null;
    if (released) {
      releasedCount++;
      const source = galleryDeliverySource({
        hasValidFinal: row.hasValidFinal === true,
        externalFinalUrl: row.externalFinalUrl,
      });
      if (source === 'link') {
        linkOnlyCount++;
      } else {
        releasedBytes += row.size;
      }
    }
    const itemSuggestions = suggestions.get(row.id) ?? [];
    return {
      ulid: row.ulid,
      number: index + 1,
      kind: isVideo ? 'video' : 'photo',
      filename: row.filename,
      gridUrl: hasGrid ? media(row.ulid, 'grade') : null,
      proofUrl: hasProof ? media(row.ulid, 'prova') : null,
      highlighted: row.highlighted,
      selected: selected.has(row.id),
      suggestedByMe: itemSuggestions.some((entry) => entry.reviewerId === reviewer.id),
      suggestedBy: decider
        ? [
            ...new Set(
              itemSuggestions
                .map((entry) => galleryFirstName(entry.name))
                .filter((name): name is string => name !== null),
            ),
          ]
        : [],
      comments: comments.get(row.id) ?? [],
      released,
      downloadUrl: released ? download(row.ulid) : null,
    };
  });

  const counts: Record<GalleryViewerFilter, number> = {
    todas: allItems.length,
    destaques: allItems.filter((item) => item.highlighted).length,
    escolhidas: selected.size,
    'nao-escolhidas': allItems.length - allItems.filter((item) => item.selected).length,
    sugeridas: allItems.filter((item) =>
      decider ? item.suggestedBy.length > 0 : item.suggestedByMe,
    ).length,
    liberadas: releasedCount,
  };
  const filters: GalleryViewerFilter[] = ['todas'];
  if (counts.liberadas > 0) filters.unshift('liberadas');
  if (counts.destaques > 0) filters.push('destaques');
  if (selectionGallery) {
    filters.push('escolhidas', 'nao-escolhidas');
    if (decider) filters.push('sugeridas');
  }
  const fallback: GalleryViewerFilter =
    mode === 'delivered' && counts.liberadas > 0 ? 'liberadas' : 'todas';
  const requested = parseGalleryViewerFilter(firstValue(input.query.filtro), fallback);
  const filter = filters.includes(requested) ? requested : fallback;
  const filtered = allItems.filter((item) => {
    switch (filter) {
      case 'destaques':
        return item.highlighted;
      case 'escolhidas':
        return item.selected;
      case 'nao-escolhidas':
        return !item.selected;
      case 'sugeridas':
        return decider ? item.suggestedBy.length > 0 : item.suggestedByMe;
      case 'liberadas':
        return item.released;
      default:
        return true;
    }
  });
  const paginate = filtered.length > GALLERY_VIEWER_PAGINATE_ABOVE;
  const totalPages = paginate ? Math.ceil(filtered.length / GALLERY_VIEWER_PAGE_SIZE) : 1;
  const requestedPage = Number.parseInt(firstValue(input.query.pagina) ?? '1', 10);
  const page = Number.isFinite(requestedPage)
    ? Math.min(Math.max(1, requestedPage), totalPages)
    : 1;
  const items = paginate
    ? filtered.slice((page - 1) * GALLERY_VIEWER_PAGE_SIZE, page * GALLERY_VIEWER_PAGE_SIZE)
    : filtered;

  const summary = selectionSummaryOf(gallery, selected.size, mode !== 'selecting');
  const submission = lastSubmission[0];
  const currentSubmission =
    submission !== undefined && submission.round === gallery.round ? submission : undefined;
  const deciderName =
    galleryFirstName(await deciderDisplayName(db, gallery.id)) ?? 'quem decide pelo cliente';

  let notice: string | null = null;
  if (mode === 'locked' && gallery.selectionDueAt !== null) {
    // G5-D9: com fotos já liberadas, o link segue abrindo e só a escolha trava.
    notice = galleryHasReleased(gallery)
      ? GALLERY_MESSAGES.deadlineReleasedNotice(
          formatIn(gallery.selectionDueAt, 'dd/MM', timeZone),
          gallery.expiresAt === null ? null : formatIn(gallery.expiresAt, 'dd/MM', timeZone),
        )
      : GALLERY_MESSAGES.deadlineLocked(
          formatIn(gallery.selectionDueAt, 'dd/MM', timeZone),
          input.agencyName,
        );
  } else if (mode === 'submitted' && currentSubmission !== undefined) {
    const at = formatIn(currentSubmission.at, "dd/MM 'às' HH:mm", timeZone);
    notice =
      currentSubmission.reviewerId === reviewer.id
        ? GALLERY_MESSAGES.submitted(at, input.agencyName)
        : GALLERY_MESSAGES.alreadySubmitted(
            galleryFirstName(currentSubmission.name) ?? currentSubmission.name,
            at,
            input.agencyName,
          );
  } else if (
    mode === 'selecting' &&
    submission !== undefined &&
    submission.round < gallery.round &&
    submission.reopenReason !== null
  ) {
    notice = GALLERY_MESSAGES.reopenedNotice(input.agencyName, submission.reopenReason);
  }

  let zip: GalleryViewerZip | null = null;
  const zipRow = zipRows[0];
  const zipExpired =
    zipRow?.expiresAt !== null &&
    zipRow?.expiresAt !== undefined &&
    zipRow.expiresAt.getTime() <= now.getTime();
  if (zipRow !== undefined && !zipExpired && zipRow.status !== GalleryDownloadStatus.Expired) {
    if (zipRow.status === GalleryDownloadStatus.Ready) {
      zip = {
        status: 'ready',
        url:
          channel === 'link'
            ? GALLERY_ROUTES.visitorZip(reviewer.ulid, zipRow.ulid)
            : GALLERY_ROUTES.zip(zipRow.ulid),
        message: 'O arquivo .zip está pronto.',
      };
    } else if (zipRow.status === GalleryDownloadStatus.Pending) {
      zip = {
        status: 'pending',
        url: null,
        message: input.hasEmail
          ? GALLERY_MESSAGES.zipPreparing
          : GALLERY_MESSAGES.zipPreparingNoEmail,
      };
    } else {
      zip = { status: 'failed', url: null, message: GALLERY_MESSAGES.zipFailed };
    }
  }

  return {
    channel,
    agencyName: input.agencyName,
    galleryUlid: gallery.ulid,
    title: gallery.title,
    message: gallery.message,
    eyebrow: galleryViewerEyebrow(allItems.length),
    selectionGallery,
    mode,
    role,
    viewerName: reviewer.name,
    deciderName,
    packageIncluded:
      selectionGallery && gallery.includedCount !== null
        ? gallery.includedCount === 1
          ? '1 foto'
          : `${gallery.includedCount} fotos`
        : null,
    extraPrice:
      selectionGallery &&
      gallery.includedCount !== null &&
      gallery.allowExtras &&
      gallery.extraPriceCents !== null
        ? formatBrl(gallery.extraPriceCents)
        : null,
    // G5-D4: "Seu pacote Essencial inclui 25 fotos. Cada foto extra custa R$ 60,00." (nunca o
    // valor total do pacote).
    packageBanner:
      selectionGallery && gallery.includedCount !== null
        ? GALLERY_MESSAGES.packageBanner(
            gallery.packageSource === GalleryPackageSource.Custom ? null : gallery.packageName,
            gallery.includedCount,
            gallery.allowExtras ? gallery.extraPriceCents : null,
          )
        : null,
    dueText:
      selectionGallery && mode === 'selecting' && gallery.selectionDueAt !== null
        ? galleryViewerDueText(gallery.selectionDueAt, timeZone)
        : null,
    availableUntil:
      gallery.expiresAt === null ? null : formatIn(gallery.expiresAt, 'dd/MM/yyyy', timeZone),
    notice,
    included: gallery.includedCount,
    allowExtras: gallery.allowExtras,
    extraPriceCents: gallery.extraPriceCents,
    summary,
    counts,
    filters,
    filter,
    page,
    totalPages,
    baseHref: input.baseHref,
    items,
    selectedItems: allItems
      .filter((item) => item.selected)
      .map((item) => ({
        ulid: item.ulid,
        number: item.number,
        filename: item.filename,
        gridUrl: item.gridUrl,
      })),
    roundComments,
    submission:
      currentSubmission === undefined
        ? null
        : {
            byName: galleryFirstName(currentSubmission.name) ?? currentSubmission.name,
            atLabel: formatIn(currentSubmission.at, "dd/MM 'às' HH:mm", timeZone),
            byMe: currentSubmission.reviewerId === reviewer.id,
          },
    delivery:
      releasedCount === 0
        ? null
        : {
            releasedCount,
            linkOnlyCount,
            sizeLabel: releasedBytes > 0 ? `cerca de ${formatFileSize(releasedBytes)}` : null,
            zip,
            hasEmail: input.hasEmail,
          },
  };
}
