import type { CalendarDayCell, CalendarThumb } from './calendar-view';

/**
 * O que o servidor entrega à tela `/portal/calendario` (só ULID, nunca id inteiro; nada técnico:
 * nem conta do Instagram, nem erro de publicação). Código puro.
 */

/** Um post no calendário do cliente. */
export interface PortalCalendarItem {
  ulid: string;
  /** A página "Post para revisão" do portal. */
  href: string;
  /** Dia em que o post cai no fuso do **seu** cliente (`AAAA-MM-DD`). */
  dayKey: string;
  /** "18:00" no fuso do cliente do post. */
  timeLabel: string;
  /** "15/03/2026 18:00" no fuso do cliente do post. */
  dateTimeLabel: string;
  /** Legenda (ou tipo) cortada em 22: o chip da grade do mês. */
  chipText: string;
  /** Legenda (ou tipo) cortada em 60: a linha da lista do celular. */
  listText: string;
  typeLabel: string;
  /** A situação no vocabulário do cliente ("Aguardando você"). */
  statusLabel: string;
  statusClasses: string;
  /** Nome do cliente, só para quem acompanha mais de um. */
  clientName: string | null;
  thumb: CalendarThumb | null;
}

export interface PortalCalendarPage {
  /** O usuário tem cliente vinculado (sem ele, só o aviso e o que fazer). */
  hasClients: boolean;
  /** "Março de 2026". */
  monthLabel: string;
  /** "Dias e horas no seu fuso (horário de Brasília)." */
  timeZoneNote: string;
  /** Dias da grade (as semanas inteiras, de segunda a domingo). */
  days: CalendarDayCell[];
  /** Os posts do período da grade, em ordem de data. */
  posts: PortalCalendarItem[];
  /** Quantos posts caem no mês (sem os dias das semanas das pontas). */
  monthPostCount: number;
  /** Dias do mês com post, em ordem: a lista do celular. */
  listDays: CalendarDayCell[];
  /** "3 posts aguardando sua aprovação", ou `null` sem nenhum. */
  awaitingLine: string | null;
  /** "Nada pendente. Próximo post previsto para 15/01." (quando não há nada aguardando). */
  nothingPendingLine: string | null;
  /** O usuário decide (rótulo do caminho para Aprovações). */
  canDecide: boolean;
  approvalsHref: string;
  hrefs: { previous: string | null; next: string | null; today: string };
}
