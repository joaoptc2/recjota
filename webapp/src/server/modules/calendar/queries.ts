import 'server-only';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, type SQL } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { calendarEventPolicy, postPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  calendarEvents,
  clients,
  mediaAssets,
  postMedia,
  posts,
  socialAccounts,
} from '@/server/db/schema';
import { memoizePerRequestByQuery } from '@/server/lib/request-memo';
import {
  type ClientOption,
  type ClientRow,
  displayTimezone,
  findClientByUlid,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { toMediaAssetView } from '@/server/modules/media/queries';
import { clientAccounts, clientCampaigns } from '@/server/modules/posts/queries';
import {
  type CalendarDayCell,
  type CalendarEventItem,
  type CalendarLinkState,
  type CalendarOption,
  type CalendarPostItem,
  type CalendarThumb,
  calendarHref,
} from '@/shared/calendar-view';
import { CalendarEventType, PostStatus, PostType } from '@/shared/enums';
import { EVENT_ROUTES } from '@/shared/planning-view';
import { POST_ROUTES } from '@/shared/posts-view';
import {
  CALENDAR_FILTER_ALL,
  CALENDAR_VIEWS,
  type CalendarPeriod,
  type CalendarView,
  type CivilDate,
  calendarPeriod,
  dayAccessibleLabel,
  dayKey,
  dayKeyIn,
  listDayHeading,
  periodContainsKey,
  periodDays,
  periodLabel,
  periodQueryRange,
  postCardText,
  sameMonth,
  shiftAnchor,
  todayIn,
} from '@/shared/rules/calendar';
import { EVENT_TYPE_CLASSES, eventTimeLabel } from '@/shared/rules/calendar-events';
import { formatDateTimeIn, formatIn, timezoneLabel } from '@/shared/rules/datetime';
import { accountHandle } from '@/shared/rules/posts';
import { limitText } from '@/shared/rules/text';
import { type CalendarQuery, parseCalendarQuery } from '@/shared/schemas/calendar';

/**
 * Leitura do calendário editorial (`EditorialCalendar` + `CalendarController`
 * do Laravel, POSTS-087 a POSTS-099, TELAS-132 a TELAS-139).
 *
 * - `viewAny` de Post (`posts.view`) para abrir; o `?cliente=` pelo seletor
 *   das telas com "Todos os clientes" (`resolveClientSelection` no modo
 *   `optional`: sem cliente ou malformado → visão agregada; cliente que o
 *   usuário não alcança → 403; inexistente → 404).
 * - Toda consulta passa pelo `tenantScope`: a visão agregada junta só os
 *   clientes que o usuário alcança (POSTS-161), sem os clientes arquivados.
 * - Fuso do calendário ("hoje", âncora, período): o do cliente escolhido;
 *   na visão agregada, o padrão da agência (POSTS-088). Cada post cai no dia
 *   e na hora do fuso do **seu** cliente — na visão agregada também (no
 *   Laravel o dia vinha do fuso da agência e a hora do fuso do cliente, e o
 *   post podia aparecer num dia diferente do que o chip dizia, POSTS-232).
 * - Conta e campanha só filtram com cliente escolhido e quando são dele (no
 *   Laravel, um id na URL filtrava sem o seletor na tela, POSTS-330).
 * - Ordem com desempate pelo id (POSTS-348): posts por `scheduled_at`
 *   (Grade: `published_at` decrescente).
 */

export interface CalendarFilters {
  status: CalendarOption[];
  types: CalendarOption[];
  /** Contas do cliente escolhido ("@usuário"); vazia na visão agregada. */
  accounts: CalendarOption[];
  /** Campanhas do cliente escolhido; vazia na visão agregada. */
  campaigns: CalendarOption[];
  /** Algum filtro diferente do padrão está valendo. */
  active: boolean;
}

export interface CalendarPage {
  client: { ulid: string; name: string } | null;
  clientOptions: ClientOption[];
  /** O usuário alcança todos os clientes (owner/admin): muda o estado vazio sem clientes. */
  seesEveryClient: boolean;
  /** Estado efetivo (conta e campanha que não são do cliente escolhido já saíram). */
  query: CalendarQuery;
  anchor: CivilDate;
  todayKey: string;
  /** Fuso do calendário (o do cliente, ou o da agência na visão agregada). */
  timeZone: string;
  timeZoneLabel: string;
  periodLabel: string;
  /** Dias da grade (Mês e Semana) e cabeçalhos da Lista; vazia na Grade. */
  days: CalendarDayCell[];
  posts: CalendarPostItem[];
  /**
   * Eventos do período (reuniões, prazos, datas comemorativas) na camada de
   * eventos — Mês, Semana e Lista; vazia na Grade. Não seguem os filtros de
   * post (status, tipo, conta, campanha).
   */
  events: CalendarEventItem[];
  filters: CalendarFilters;
  hrefs: {
    previous: string | null;
    next: string | null;
    today: string;
    views: Record<CalendarView, string>;
    clearFilters: string;
    newPost: string | null;
    /** "Novo evento" (`calendar.manage`), no cliente escolhido e no dia de hoje. */
    newEvent: string | null;
  };
  /** O que o seletor de cliente mantém ao trocar (visão, âncora, status e tipo). */
  clientSelectorKeep: Record<string, string>;
  /** Campos que o formulário dos filtros mantém (cliente, visão e âncora). */
  filterKeep: Record<string, string>;
}

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

function optionsFromStatus(): CalendarOption[] {
  return PostStatus.values.map((value) => ({ value, label: PostStatus.label(value) }));
}

function optionsFromType(): CalendarOption[] {
  return PostType.values.map((value) => ({ value, label: PostType.label(value) }));
}

interface CalendarRow {
  id: number;
  ulid: string;
  clientId: number;
  type: PostType;
  status: PostStatus;
  caption: string | null;
  scheduledAt: Date | null;
  publishedAt: Date | null;
  clientName: string;
  clientTimezone: string | null;
  accountUsername: string | null;
  accountDisplayName: string | null;
  accountId: number | null;
}

/** Primeira mídia (não excluída) de cada post e quantas o post tem. */
export async function coverMedia(
  postIds: readonly number[],
  db: DbOrTx,
): Promise<Map<number, { thumb: CalendarThumb; count: number }>> {
  const covers = new Map<number, { thumb: CalendarThumb; count: number }>();
  if (postIds.length === 0) {
    return covers;
  }
  const rows = await db
    .select({ postId: postMedia.postId, asset: mediaAssets })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(and(inArray(postMedia.postId, [...postIds]), isNull(mediaAssets.deletedAt)))
    .orderBy(asc(postMedia.postId), asc(postMedia.position), asc(postMedia.id));
  for (const row of rows) {
    const current = covers.get(row.postId);
    if (current !== undefined) {
      current.count += 1;
      continue;
    }
    const view = toMediaAssetView(row.asset);
    covers.set(row.postId, {
      thumb: {
        url: view.thumbUrl,
        processingStatus: row.asset.processingStatus,
        isVideo: view.isVideo,
      },
      count: 1,
    });
  }
  return covers;
}

async function loadPosts(
  ctx: RequestContext,
  view: CalendarView,
  period: CalendarPeriod,
  conditions: SQL[],
  db: DbOrTx,
): Promise<CalendarRow[]> {
  const range = periodQueryRange(period);
  const dateColumn = view === 'grade' ? posts.publishedAt : posts.scheduledAt;
  const where = and(
    tenantScope(ctx, posts.clientId),
    isNull(posts.deletedAt),
    isNull(clients.deletedAt),
    ...conditions,
    ...(view === 'grade' ? [eq(posts.status, PostStatus.Published)] : []),
    isNotNull(dateColumn),
    gte(dateColumn, range.start),
    lt(dateColumn, range.end),
  );
  return db
    .select({
      id: posts.id,
      ulid: posts.ulid,
      clientId: posts.clientId,
      type: posts.type,
      status: posts.status,
      caption: posts.caption,
      scheduledAt: posts.scheduledAt,
      publishedAt: posts.publishedAt,
      clientName: clients.name,
      clientTimezone: clients.timezone,
      accountUsername: socialAccounts.username,
      accountDisplayName: socialAccounts.displayName,
      accountId: socialAccounts.id,
    })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .leftJoin(
      socialAccounts,
      and(eq(socialAccounts.id, posts.socialAccountId), isNull(socialAccounts.deletedAt)),
    )
    .where(where)
    .orderBy(
      ...(view === 'grade'
        ? [desc(posts.publishedAt), desc(posts.id)]
        : [asc(posts.scheduledAt), asc(posts.id)]),
    );
}

/**
 * Eventos do período no fuso do cliente de cada um (como os posts): faixa UTC
 * com um dia de folga de cada lado e, depois, o dia civil conferido. Mesmo
 * escopo dos posts (`tenantScope`, sem clientes arquivados nem eventos
 * excluídos); ordem por início (dia inteiro primeiro no mesmo instante) e id.
 */
async function loadEvents(
  ctx: RequestContext,
  period: CalendarPeriod,
  clientId: number | null,
  db: DbOrTx,
): Promise<CalendarEventItem[]> {
  const range = periodQueryRange(period);
  const rows = await db
    .select({
      ulid: calendarEvents.ulid,
      title: calendarEvents.title,
      type: calendarEvents.type,
      startsAt: calendarEvents.startsAt,
      endsAt: calendarEvents.endsAt,
      allDay: calendarEvents.allDay,
      location: calendarEvents.location,
      clientName: clients.name,
      clientTimezone: clients.timezone,
    })
    .from(calendarEvents)
    .innerJoin(clients, eq(clients.id, calendarEvents.clientId))
    .where(
      and(
        tenantScope(ctx, calendarEvents.clientId),
        isNull(calendarEvents.deletedAt),
        isNull(clients.deletedAt),
        clientId === null ? undefined : eq(calendarEvents.clientId, clientId),
        gte(calendarEvents.startsAt, range.start),
        lt(calendarEvents.startsAt, range.end),
      ),
    )
    .orderBy(asc(calendarEvents.startsAt), desc(calendarEvents.allDay), asc(calendarEvents.id));
  return rows.flatMap((row): CalendarEventItem[] => {
    const timeZone = displayTimezone(row.clientTimezone);
    const key = dayKeyIn(row.startsAt, timeZone);
    if (!periodContainsKey(period, key)) {
      return [];
    }
    return [
      {
        ulid: row.ulid,
        href: EVENT_ROUTES.show(row.ulid),
        dayKey: key,
        timeLabel: eventTimeLabel(row, timeZone),
        chipText: limitText(row.title, 22),
        listText: limitText(row.title, 60),
        typeLabel: CalendarEventType.label(row.type),
        typeClasses: EVENT_TYPE_CLASSES[row.type],
        clientName: row.clientName,
        location: row.location,
      },
    ];
  });
}

function toItem(
  ctx: RequestContext,
  row: CalendarRow,
  date: Date,
  timeZone: string,
  cover: { thumb: CalendarThumb; count: number } | undefined,
): CalendarPostItem {
  const typeLabel = PostType.label(row.type);
  return {
    ulid: row.ulid,
    href: POST_ROUTES.show(row.ulid),
    dayKey: dayKeyIn(date, timeZone),
    timeLabel: row.scheduledAt === null ? '' : formatIn(row.scheduledAt, 'HH:mm', timeZone),
    dateTimeLabel: formatDateTimeIn(row.scheduledAt, timeZone),
    chipText: postCardText(row.caption, typeLabel, 22),
    listText: postCardText(row.caption, typeLabel, 60),
    typeLabel,
    accountLabel:
      row.accountId === null
        ? 'conta a definir'
        : accountHandle({ username: row.accountUsername, displayName: row.accountDisplayName }),
    statusLabel: PostStatus.label(row.status),
    statusClasses: PostStatus.badgeClasses(row.status),
    clientName: row.clientName,
    timeZoneLabel: timezoneLabel(timeZone),
    // Só quem pode reagendar arrasta (no Laravel o chip era arrastável para todos e o
    // criador recebia 403 ao soltar, POSTS-099, POSTS-226); publicando/publicado não se move.
    movable:
      PostStatus.isMovableInCalendar(row.status) &&
      can(ctx, postPolicy, 'reschedule', { clientId: row.clientId, status: row.status }),
    thumb: cover?.thumb ?? null,
    mediaCount: cover?.count ?? 0,
    publishedLabel:
      row.publishedAt === null ? '—' : formatIn(row.publishedAt, 'dd/MM/yyyy', timeZone),
  };
}

/**
 * `/painel/calendario`: tudo o que a tela mostra, já no fuso certo. `now`
 * entra de fora para os testes não dependerem da data do dia.
 */
export async function getCalendarPage(
  ctx: RequestContext,
  params: Readonly<Record<string, string | string[] | undefined>>,
  now: Date = new Date(),
): Promise<CalendarPage> {
  assertCan(ctx, postPolicy, 'viewAny');
  const requested = parseCalendarQuery(params);
  const selection = await resolveClientSelection(ctx, first(params.cliente), 'optional');
  const db = getDb();
  // Com um cliente só, o calendário abre nele (no Laravel, sem seletor, ficava na visão
  // agregada, sem os filtros de conta e campanha, POSTS-240).
  const chosen =
    selection.selected ?? (selection.options.length === 1 ? (selection.options[0] ?? null) : null);
  const client: ClientRow | null = chosen === null ? null : await findClientByUlid(chosen.ulid, db);
  const timeZone = displayTimezone(client?.timezone ?? null);

  // Conta e campanha: só do cliente escolhido (e por ULID).
  const accounts = client === null ? [] : await clientAccounts(ctx, client.id, db);
  const campaigns = client === null ? [] : await clientCampaigns(ctx, client.id, db);
  const account = accounts.find((item) => item.ulid === requested.accountId) ?? null;
  const campaign = campaigns.find((item) => item.ulid === requested.campaignId) ?? null;
  const query: CalendarQuery = {
    ...requested,
    accountId: account?.ulid ?? null,
    campaignId: campaign?.ulid ?? null,
  };

  const today = todayIn(timeZone, now);
  const anchor = query.anchor ?? today;
  const period = calendarPeriod(query.view, anchor);

  const conditions: SQL[] = [];
  if (client !== null) {
    conditions.push(eq(posts.clientId, client.id));
  }
  if (query.status !== CALENDAR_FILTER_ALL) {
    conditions.push(eq(posts.status, query.status));
  }
  if (query.type !== CALENDAR_FILTER_ALL) {
    conditions.push(eq(posts.type, query.type));
  }
  if (account !== null) {
    conditions.push(eq(posts.socialAccountId, account.id));
  }
  if (campaign !== null) {
    conditions.push(eq(posts.campaignId, campaign.id));
  }

  const hasClients = selection.options.length > 0;
  const rows = hasClients ? await loadPosts(ctx, query.view, period, conditions, db) : [];
  // Cada post pelo dia em que cai no fuso do seu cliente; a faixa da consulta tem folga
  // de um dia de cada lado (fusos de −12 h a +14 h), e o que cai fora do período sai aqui.
  const placed = rows.flatMap((row) => {
    const date = query.view === 'grade' ? row.publishedAt : row.scheduledAt;
    if (date === null) {
      return [];
    }
    const postTimeZone = displayTimezone(row.clientTimezone);
    return periodContainsKey(period, dayKeyIn(date, postTimeZone))
      ? [{ row, date, timeZone: postTimeZone }]
      : [];
  });
  const events =
    hasClients && query.view !== 'grade'
      ? await loadEvents(ctx, period, client?.id ?? null, db)
      : [];
  const covers = await coverMedia(
    placed.map(({ row }) => row.id),
    db,
  );
  const items = placed.map(({ row, date, timeZone: postTimeZone }) =>
    toItem(ctx, row, date, postTimeZone, covers.get(row.id)),
  );

  const todayKey = dayKey(today);
  const days: CalendarDayCell[] =
    query.view === 'grade'
      ? []
      : periodDays(period).map((day) => ({
          key: dayKey(day),
          dayNumber: day.day,
          isToday: dayKey(day) === todayKey,
          outsideMonth: query.view === 'mes' && !sameMonth(day, anchor),
          heading: listDayHeading(day),
          accessibleLabel: dayAccessibleLabel(day),
        }));

  const base: CalendarLinkState = {
    cliente: client?.ulid ?? null,
    view: query.view,
    anchor: query.anchor,
    status: query.status,
    type: query.type,
    accountId: query.accountId,
    campaignId: query.campaignId,
  };
  const previous = shiftAnchor(query.view, anchor, -1);
  const next = shiftAnchor(query.view, anchor, 1);
  const views = Object.fromEntries(
    CALENDAR_VIEWS.map((view) => [view, calendarHref({ ...base, view })]),
  ) as Record<CalendarView, string>;

  const clientSelectorKeep: Record<string, string> = {};
  if (query.view !== 'mes') clientSelectorKeep.view = query.view;
  if (query.anchor !== null) clientSelectorKeep.anchor = dayKey(query.anchor);
  if (query.status !== CALENDAR_FILTER_ALL) clientSelectorKeep.status = query.status;
  if (query.type !== CALENDAR_FILTER_ALL) clientSelectorKeep.type = query.type;

  const filterKeep: Record<string, string> = {};
  if (client !== null) filterKeep.cliente = client.ulid;
  if (query.view !== 'mes') filterKeep.view = query.view;
  if (query.anchor !== null) filterKeep.anchor = dayKey(query.anchor);

  return {
    client: client === null ? null : { ulid: client.ulid, name: client.name },
    clientOptions: selection.options,
    seesEveryClient: ctx.system === true || ctx.accessibleClientIds === 'all',
    query,
    anchor,
    todayKey,
    timeZone,
    timeZoneLabel: timezoneLabel(timeZone),
    periodLabel: periodLabel(query.view, anchor),
    days,
    posts: items,
    events,
    filters: {
      status: optionsFromStatus(),
      types: optionsFromType(),
      accounts: accounts.map((item) => ({ value: item.ulid, label: accountHandle(item) })),
      campaigns: campaigns.map((item) => ({ value: item.ulid, label: item.name })),
      active:
        query.status !== CALENDAR_FILTER_ALL ||
        query.type !== CALENDAR_FILTER_ALL ||
        query.accountId !== null ||
        query.campaignId !== null,
    },
    hrefs: {
      previous: previous === null ? null : calendarHref({ ...base, anchor: previous }),
      next: next === null ? null : calendarHref({ ...base, anchor: next }),
      today: calendarHref({ ...base, anchor: null }),
      views,
      clearFilters: calendarHref({
        cliente: base.cliente,
        view: query.view,
        anchor: query.anchor,
      }),
      newPost:
        can(ctx, postPolicy, 'create') && hasClients ? POST_ROUTES.create(client?.ulid) : null,
      newEvent:
        can(ctx, calendarEventPolicy, 'create') && hasClients
          ? EVENT_ROUTES.create({ cliente: client?.ulid ?? null })
          : null,
    },
    clientSelectorKeep,
    filterKeep,
  };
}

/** O calendário uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadCalendarPage = memoizePerRequestByQuery((ctx, query) =>
  getCalendarPage(ctx, query),
);
