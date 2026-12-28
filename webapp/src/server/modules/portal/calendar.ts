import 'server-only';
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { Permission } from '@/server/authz/permissions';
import { postPolicy } from '@/server/authz/policies';
import { allowsGlobally, assertCan } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { approvals, clients, posts } from '@/server/db/schema';
import { memoizePerRequestByQuery } from '@/server/lib/request-memo';
import { coverMedia } from '@/server/modules/calendar/queries';
import { displayTimezone, listClientOptions } from '@/server/modules/clients/queries';
import { PORTAL_ROUTES } from '@/shared/approval-queue-view';
import type { CalendarDayCell } from '@/shared/calendar-view';
import { AppModule, ApprovalStatus, PostStatus, PostType } from '@/shared/enums';
import type { PortalCalendarItem, PortalCalendarPage } from '@/shared/portal-calendar-view';
import { CLIENT_HIDDEN_STATUSES } from '@/shared/rules/approval-queue';
import {
  calendarPeriod,
  dayAccessibleLabel,
  dayKey,
  dayKeyIn,
  listDayHeading,
  monthLabel,
  periodContainsKey,
  periodDays,
  periodQueryRange,
  postCardText,
  sameMonth,
  startOfMonth,
  todayIn,
} from '@/shared/rules/calendar';
import { formatDateTimeIn, formatIn, timezoneLabel } from '@/shared/rules/datetime';
import {
  clientStatusClasses,
  clientStatusLabel,
  PORTAL_CALENDAR_TEXT,
  PORTAL_MONTH_PARAM,
  parsePortalMonth,
  portalAwaitingLine,
  portalCalendarDate,
  portalCalendarHref,
  portalNothingPendingLine,
  shiftPortalMonth,
} from '@/shared/rules/portal-calendar';
import { portalTimeZone } from './queries';

/**
 * Calendário do portal (`/portal/calendario`; Fase 1, ARQUITETURA §34): o mês dos posts dos
 * clientes do usuário, só leitura. Reaproveita as regras do calendário da agência
 * (`src/shared/rules/calendar.ts`: período do mês com as semanas inteiras, faixa UTC com folga
 * e o dia conferido no fuso de cada cliente) e a miniatura dele (`coverMedia`).
 *
 * - `viewAny` de Post (`posts.view`, aprovador e visualizador do cliente); sem ele, 403 — como
 *   `/portal/aprovacoes`. Usuário do cliente sem papel nem vê o item no menu.
 * - Tenancy: `tenantScope` (só os clientes vinculados, sem os arquivados). Rascunho e revisão
 *   interna nunca aparecem (`CLIENT_HIDDEN_STATUSES`, a regra do resto do portal).
 * - O publicado cai no dia em que foi ao ar (`published_at`); os outros, na data planejada
 *   (`portalCalendarDate`). Post sem data não entra no mês.
 * - "Hoje" e o mês padrão no fuso do portal (o do cliente da marca, `portalTimeZone`); cada post
 *   no fuso do **seu** cliente.
 * - O contador conta todos os posts aguardando o cliente (de qualquer mês, com ou sem data).
 */

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export async function getPortalCalendar(
  ctx: RequestContext,
  params: Readonly<Record<string, string | string[] | undefined>>,
  now: Date = new Date(),
): Promise<PortalCalendarPage> {
  assertCan(ctx, postPolicy, 'viewAny');
  const db = getDb();
  const options = await listClientOptions(ctx);
  const zone = await portalTimeZone(ctx);
  const today = todayIn(zone, now);
  const month = parsePortalMonth(first(params[PORTAL_MONTH_PARAM])) ?? startOfMonth(today);
  const period = calendarPeriod('mes', month);
  const todayKey = dayKey(today);
  const previous = shiftPortalMonth(month, -1);
  const next = shiftPortalMonth(month, 1);
  const days: CalendarDayCell[] = periodDays(period).map((day) => ({
    key: dayKey(day),
    dayNumber: day.day,
    isToday: dayKey(day) === todayKey,
    outsideMonth: !sameMonth(day, month),
    heading: listDayHeading(day),
    accessibleLabel: dayAccessibleLabel(day),
  }));
  const canDecidePermission = allowsGlobally(ctx, Permission.ApprovalsDecide, AppModule.Aprovacoes);
  const base = {
    monthLabel: monthLabel(month),
    timeZoneNote: PORTAL_CALENDAR_TEXT.timeZoneNote(timezoneLabel(zone)),
    days,
    approvalsHref: PORTAL_ROUTES.approvals,
    hrefs: {
      previous: previous === null ? null : portalCalendarHref(previous),
      next: next === null ? null : portalCalendarHref(next),
      today: portalCalendarHref(null),
    },
  };

  if (options.length === 0) {
    return {
      ...base,
      hasClients: false,
      posts: [],
      monthPostCount: 0,
      listDays: [],
      awaitingLine: null,
      nothingPendingLine: null,
      canDecide: false,
    };
  }

  const showClient = options.length > 1;
  const visible = and(
    tenantScope(ctx, posts.clientId),
    isNull(posts.deletedAt),
    isNull(clients.deletedAt),
    notInArray(posts.status, [...CLIENT_HIDDEN_STATUSES]),
  );
  const range = periodQueryRange(period);
  const rows = await db
    .select({
      id: posts.id,
      ulid: posts.ulid,
      status: posts.status,
      type: posts.type,
      caption: posts.caption,
      scheduledAt: posts.scheduledAt,
      publishedAt: posts.publishedAt,
      clientName: clients.name,
      clientTimezone: clients.timezone,
    })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .where(
      and(
        visible,
        or(
          and(
            isNotNull(posts.scheduledAt),
            gte(posts.scheduledAt, range.start),
            lt(posts.scheduledAt, range.end),
          ),
          and(
            eq(posts.status, PostStatus.Published),
            isNotNull(posts.publishedAt),
            gte(posts.publishedAt, range.start),
            lt(posts.publishedAt, range.end),
          ),
        ),
      ),
    )
    .orderBy(asc(posts.id));

  // Cada post pelo dia em que cai no fuso do seu cliente; a faixa tem folga de um dia de cada
  // lado (fusos de −12 h a +14 h), e o que cai fora das semanas da grade sai aqui.
  const placed = rows
    .flatMap((row) => {
      const date = portalCalendarDate(row);
      if (date === null) {
        return [];
      }
      const timeZone = displayTimezone(row.clientTimezone);
      const key = dayKeyIn(date, timeZone);
      return periodContainsKey(period, key) ? [{ row, date, timeZone, key }] : [];
    })
    .sort((a, b) => a.date.getTime() - b.date.getTime() || a.row.id - b.row.id);
  const covers = await coverMedia(
    placed.map(({ row }) => row.id),
    db,
  );
  const items: PortalCalendarItem[] = placed.map(({ row, date, timeZone, key }) => {
    const typeLabel = PostType.label(row.type);
    return {
      ulid: row.ulid,
      href: PORTAL_ROUTES.post(row.ulid),
      dayKey: key,
      timeLabel: formatIn(date, 'HH:mm', timeZone),
      dateTimeLabel: formatDateTimeIn(date, timeZone),
      chipText: postCardText(row.caption, typeLabel, 22),
      listText: postCardText(row.caption, typeLabel, 60),
      typeLabel,
      statusLabel: clientStatusLabel(row.status),
      statusClasses: clientStatusClasses(row.status),
      clientName: showClient ? row.clientName : null,
      thumb: covers.get(row.id)?.thumb ?? null,
    };
  });
  const withPosts = new Set(items.map((item) => item.dayKey));
  const listDays = days.filter((day) => !day.outsideMonth && withPosts.has(day.key));
  const inMonth = new Set(days.filter((day) => !day.outsideMonth).map((day) => day.key));

  // Aguardando o cliente (qualquer mês, com ou sem data) e, para o rótulo do caminho, se há
  // algum pedido pendente da versão atual (o mesmo predicado do "Seu painel": sem ele, "Ver").
  const awaitingRows = await db
    .select({ id: posts.id })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .where(and(visible, eq(posts.status, PostStatus.AwaitingClient)));
  const [decidable] =
    !canDecidePermission || awaitingRows.length === 0
      ? []
      : await db
          .select({ postId: approvals.postId })
          .from(approvals)
          .innerJoin(posts, eq(posts.id, approvals.postId))
          .where(
            and(
              inArray(
                approvals.postId,
                awaitingRows.map((row) => row.id),
              ),
              eq(approvals.status, ApprovalStatus.Pending),
              eq(approvals.postVersion, posts.currentVersion),
            ),
          )
          .limit(1);

  // Nada pendente: a data do próximo post planejado (aprovado ou agendado, de agora em diante).
  const [nextPlanned] =
    awaitingRows.length > 0
      ? []
      : await db
          .select({ scheduledAt: posts.scheduledAt, clientTimezone: clients.timezone })
          .from(posts)
          .innerJoin(clients, eq(clients.id, posts.clientId))
          .where(
            and(
              visible,
              inArray(posts.status, [PostStatus.Approved, PostStatus.Scheduled]),
              gte(posts.scheduledAt, now),
            ),
          )
          .orderBy(sql`${posts.scheduledAt} asc`, asc(posts.id))
          .limit(1);

  return {
    ...base,
    hasClients: true,
    posts: items,
    monthPostCount: items.filter((item) => inMonth.has(item.dayKey)).length,
    listDays,
    awaitingLine: portalAwaitingLine(awaitingRows.length, canDecidePermission),
    nothingPendingLine:
      awaitingRows.length > 0
        ? null
        : portalNothingPendingLine(
            nextPlanned?.scheduledAt == null
              ? null
              : formatIn(
                  nextPlanned.scheduledAt,
                  'dd/MM/yyyy',
                  displayTimezone(nextPlanned.clientTimezone),
                ),
          ),
    canDecide: canDecidePermission && decidable !== undefined,
  };
}

/** O calendário do portal uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadPortalCalendar = memoizePerRequestByQuery((ctx, query) =>
  getPortalCalendar(ctx, query),
);
