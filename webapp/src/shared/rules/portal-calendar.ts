import { PostStatus } from '../enums/post-status';
import { addMonthsNoOverflow, CIVIL_DATE_RANGE, type CivilDate, startOfMonth } from './calendar';

/**
 * Calendário do portal do cliente (`/portal/calendario`; Fase 1, docs/PRODUTO.md e
 * ARQUITETURA §34) — código puro (servidor e testes). O cliente vê o mês dos posts dele, só
 * leitura: sem arrastar, sem filtros, com a situação de cada post em texto e cor no
 * vocabulário dele ("Aguardando você", não "Aguardando cliente"). Rascunho e revisão interna
 * nunca aparecem (a mesma regra do resto do portal, `isPostVisibleToClient`).
 *
 * O mês vai na URL como `?mes=AAAA-MM`; valor ausente ou inválido abre o mês de hoje no fuso
 * do cliente do portal (nunca erro: um link velho ou digitado errado só volta para hoje).
 */

export const PORTAL_CALENDAR_PATH = '/portal/calendario';
export const PORTAL_MONTH_PARAM = 'mes';

const MONTH_KEY = /^(\d{4})-(\d{2})$/;

/**
 * `AAAA-MM` de um mês dentro de `CIVIL_DATE_RANGE` → o dia 1 desse mês; qualquer outro valor
 * (dia junto, texto livre, mês 13, ano fora da faixa) é `null`.
 */
export function parsePortalMonth(value: unknown): CivilDate | null {
  if (typeof value !== 'string') {
    return null;
  }
  const match = MONTH_KEY.exec(value);
  if (match === null) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    return null;
  }
  if (year < CIVIL_DATE_RANGE.minYear || year > CIVIL_DATE_RANGE.maxYear) {
    return null;
  }
  return { year, month, day: 1 };
}

/** `AAAA-MM`. */
export function portalMonthKey(date: CivilDate): string {
  return `${String(date.year).padStart(4, '0')}-${String(date.month).padStart(2, '0')}`;
}

/** `/portal/calendario` (mês de hoje) ou `/portal/calendario?mes=AAAA-MM`. */
export function portalCalendarHref(month: CivilDate | null = null): string {
  return month === null
    ? PORTAL_CALENDAR_PATH
    : `${PORTAL_CALENDAR_PATH}?${PORTAL_MONTH_PARAM}=${portalMonthKey(month)}`;
}

/** O mês anterior/seguinte (dia 1); fora de `CIVIL_DATE_RANGE`, `null` (a seta some). */
export function shiftPortalMonth(month: CivilDate, step: number): CivilDate | null {
  const next = startOfMonth(addMonthsNoOverflow(month, step));
  return next.year >= CIVIL_DATE_RANGE.minYear && next.year <= CIVIL_DATE_RANGE.maxYear
    ? next
    : null;
}

/**
 * A situação no vocabulário do cliente. As cores são as do `PostStatus` (o mesmo selo do
 * painel). Rascunho e revisão interna não chegam ao portal; o rótulo deles existe só para a
 * tabela ser completa. "Falhou" é coisa da equipe (o post não saiu na data e precisa de outra):
 * para o cliente, "Aguardando nova data".
 */
const CLIENT_STATUS_LABELS: Readonly<Record<PostStatus, string>> = Object.freeze({
  draft: 'Em preparação',
  in_review: 'Em preparação',
  awaiting_client: 'Aguardando você',
  changes_requested: 'Ajustes pedidos',
  rejected: 'Reprovado',
  approved: 'Aprovado',
  scheduled: 'Agendado',
  publishing: 'Publicando',
  published: 'Publicado',
  failed: 'Aguardando nova data',
  canceled: 'Cancelado',
});

export function clientStatusLabel(status: PostStatus): string {
  return CLIENT_STATUS_LABELS[status];
}

export function clientStatusClasses(status: PostStatus): string {
  return PostStatus.badgeClasses(status);
}

/**
 * O dia em que o post aparece no calendário do cliente: o publicado, no dia em que foi ao ar
 * (`published_at`, a data que a equipe informou ao marcar como publicado; sem ela, a planejada);
 * os outros, na data planejada (`scheduled_at`). Sem data nenhuma, o post não entra no mês.
 */
export function portalCalendarDate(post: {
  status: PostStatus;
  scheduledAt: Date | null;
  publishedAt: Date | null;
}): Date | null {
  if (post.status === PostStatus.Published) {
    return post.publishedAt ?? post.scheduledAt;
  }
  return post.scheduledAt;
}

/**
 * O contador do topo: "3 posts aguardando sua aprovação" para quem decide; "3 posts aguardando
 * aprovação" para o visualizador (ele acompanha, não decide). Sem nenhum, `null`.
 */
export function portalAwaitingLine(count: number, canDecide: boolean): string | null {
  if (count <= 0) {
    return null;
  }
  const posts = count === 1 ? '1 post aguardando' : `${count} posts aguardando`;
  return canDecide ? `${posts} sua aprovação` : `${posts} aprovação`;
}

/** Sem nada pendente: "Nada pendente." e, havendo, a data do próximo post planejado. */
export function portalNothingPendingLine(nextPlannedLabel: string | null): string {
  return nextPlannedLabel === null
    ? 'Nada pendente.'
    : `Nada pendente. Próximo post previsto para ${nextPlannedLabel}.`;
}

export const PORTAL_CALENDAR_TEXT = Object.freeze({
  title: 'Calendário',
  subtitle: 'Os seus posts do mês',
  previous: 'Mês anterior',
  next: 'Próximo mês',
  today: 'Hoje',
  emptyMonthTitle: 'Nenhum post neste mês',
  emptyMonthHint:
    'Use as setas para ver outros meses. Quando a equipe planejar posts para este mês, eles aparecem aqui com a data e a situação de cada um.',
  timeZoneNote: (label: string) => `Dias e horas no seu fuso (${label}).`,
});
