import { ChevronLeft, ChevronRight } from 'lucide-react';
import NextLink from 'next/link';
import { CalendarThumb } from '@/components/calendar/calendar-thumb';
import { cn } from '@/components/ui/cn';
import { Badge } from '@/components/ui/display';
import type { CalendarDayCell } from '@/shared/calendar-view';
import type { PortalCalendarItem, PortalCalendarPage } from '@/shared/portal-calendar-view';
import { WEEKDAY_HEADERS } from '@/shared/rules/calendar';
import { PORTAL_CALENDAR_TEXT } from '@/shared/rules/portal-calendar';

/**
 * Calendário do portal (`/portal/calendario`; Fase 1, ARQUITETURA §34): só leitura, Server
 * Component (nada de arrastar). A partir de 640 px, o mês em grade (semanas de segunda a
 * domingo, os dias das pontas em fundo apagado); abaixo, a lista dos dias do mês com post. Cada
 * post diz a situação em texto **e** cor (o selo do `PostStatus`, no vocabulário do cliente) e
 * leva à página "Post para revisão".
 */

function byDay(posts: readonly PortalCalendarItem[]): Map<string, PortalCalendarItem[]> {
  const map = new Map<string, PortalCalendarItem[]>();
  for (const post of posts) {
    map.set(post.dayKey, [...(map.get(post.dayKey) ?? []), post]);
  }
  return map;
}

/** Setas, "Hoje" e o mês (o título da seção). */
export function PortalCalendarToolbar({ page }: { page: PortalCalendarPage }) {
  const arrow =
    'inline-flex size-10 items-center justify-center rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand-600 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800';
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id="mes-do-calendario" className="text-base font-semibold" data-testid="portal-month">
        {page.monthLabel}
      </h2>
      <nav aria-label="Navegar pelos meses" className="flex items-center gap-2">
        {page.hrefs.previous !== null && (
          <NextLink
            href={page.hrefs.previous}
            prefetch={false}
            aria-label={PORTAL_CALENDAR_TEXT.previous}
            className={arrow}
          >
            <ChevronLeft aria-hidden="true" size={18} />
          </NextLink>
        )}
        <NextLink
          href={page.hrefs.today}
          prefetch={false}
          className="inline-flex h-10 items-center rounded-lg border border-slate-300 px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand-600 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          {PORTAL_CALENDAR_TEXT.today}
        </NextLink>
        {page.hrefs.next !== null && (
          <NextLink
            href={page.hrefs.next}
            prefetch={false}
            aria-label={PORTAL_CALENDAR_TEXT.next}
            className={arrow}
          >
            <ChevronRight aria-hidden="true" size={18} />
          </NextLink>
        )}
      </nav>
    </div>
  );
}

/** O mês em grade (≥ 640 px). */
export function PortalCalendarGrid({ page }: { page: PortalCalendarPage }) {
  const posts = byDay(page.posts);
  return (
    <div className="hidden sm:block" data-testid="portal-calendar-grid">
      <div
        aria-hidden="true"
        className="grid grid-cols-7 gap-px rounded-t-lg bg-slate-200 text-center text-xs font-medium dark:bg-slate-800"
      >
        {WEEKDAY_HEADERS.map((weekday) => (
          <div key={weekday} className="bg-slate-50 py-2 dark:bg-slate-900">
            {weekday}
          </div>
        ))}
      </div>
      <ol className="grid grid-cols-7 gap-px overflow-hidden rounded-b-lg bg-slate-200 dark:bg-slate-800">
        {page.days.map((day) => (
          <GridDay key={day.key} day={day} posts={posts.get(day.key) ?? []} />
        ))}
      </ol>
    </div>
  );
}

function GridDay({ day, posts }: { day: CalendarDayCell; posts: readonly PortalCalendarItem[] }) {
  return (
    <li
      data-day={day.key}
      className={cn(
        'min-h-28 min-w-0 p-1.5',
        day.outsideMonth ? 'bg-slate-50 dark:bg-slate-950' : 'bg-white dark:bg-slate-900',
      )}
    >
      <p
        className={cn(
          'mb-1 text-right text-[11px]',
          day.isToday
            ? 'font-bold text-brand-600 dark:text-brand-400'
            : day.outsideMonth
              ? 'text-slate-600 dark:text-slate-400'
              : 'text-slate-700 dark:text-slate-300',
        )}
      >
        <span aria-hidden="true">{day.dayNumber}</span>
        <span className="sr-only">
          {day.accessibleLabel}
          {day.isToday ? ' (hoje)' : ''}
        </span>
      </p>
      {posts.length > 0 && (
        <ul className="space-y-1">
          {posts.map((post) => (
            <li key={post.ulid} data-post={post.ulid}>
              <NextLink
                href={post.href}
                prefetch={false}
                title={`${post.dateTimeLabel} — ${post.statusLabel}${post.clientName === null ? '' : ` — ${post.clientName}`}`}
                className={cn(
                  // `relative`: o texto `sr-only` (absoluto) fica preso ao chip e não alarga a
                  // página na coluna do domingo.
                  'relative block min-w-0 rounded px-1.5 py-1 text-[11px] leading-4 ring-1 ring-inset focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600',
                  post.statusClasses,
                )}
              >
                <span className="block truncate font-semibold">{post.statusLabel}</span>
                <span className="block truncate">
                  {post.timeLabel} {post.chipText}
                </span>
                {post.clientName !== null && (
                  <span className="block truncate opacity-90">{post.clientName}</span>
                )}
              </NextLink>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** A lista do celular (< 640 px): só os dias do mês com post. */
export function PortalCalendarList({ page }: { page: PortalCalendarPage }) {
  const posts = byDay(page.posts);
  return (
    <ol className="space-y-4 sm:hidden" data-testid="portal-calendar-list">
      {page.listDays.map((day) => (
        <li key={day.key} data-day={day.key}>
          <h3
            className={cn(
              'mb-2 text-xs font-semibold uppercase tracking-wide',
              day.isToday
                ? 'text-brand-700 dark:text-brand-300'
                : 'text-slate-600 dark:text-slate-400',
            )}
          >
            <span aria-hidden="true">
              {day.heading}
              {day.isToday ? ' · hoje' : ''}
            </span>
            <span className="sr-only">
              {day.accessibleLabel}
              {day.isToday ? ' (hoje)' : ''}
            </span>
          </h3>
          <ul className="space-y-2">
            {(posts.get(day.key) ?? []).map((post) => (
              <li key={post.ulid} data-post={post.ulid}>
                <NextLink
                  href={post.href}
                  prefetch={false}
                  className="card flex min-w-0 items-center gap-3 p-3 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand-600 dark:hover:bg-slate-900"
                >
                  <span className="size-12 shrink-0 overflow-hidden rounded-md bg-slate-100 dark:bg-slate-800">
                    <CalendarThumb thumb={post.thumb} compact />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium [overflow-wrap:anywhere]">
                      {post.listText}
                    </span>
                    <span className="mt-0.5 block text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">
                      {post.timeLabel} · {post.typeLabel}
                      {post.clientName !== null && ` · ${post.clientName}`}
                    </span>
                  </span>
                  <Badge classes={post.statusClasses} className="shrink-0">
                    {post.statusLabel}
                  </Badge>
                </NextLink>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}
