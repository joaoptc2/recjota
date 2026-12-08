import type { MediaProcessingStatus } from './enums/media-processing-status';
import { CALENDAR_FILTER_ALL, type CalendarView, type CivilDate, dayKey } from './rules/calendar';
import type { CalendarStatusFilter, CalendarTypeFilter } from './schemas/calendar';

/**
 * Formas do que o servidor entrega à tela do calendário — só ULID, nunca id
 * inteiro. Código puro: os componentes cliente importam daqui, não de
 * `src/server`.
 */

/** Estado do calendário que vai para a URL (os padrões ficam de fora). */
export interface CalendarLinkState {
  cliente?: string | null;
  view?: CalendarView;
  anchor?: CivilDate | null;
  status?: CalendarStatusFilter;
  type?: CalendarTypeFilter;
  accountId?: string | null;
  campaignId?: string | null;
}

export const CALENDAR_PATH = '/painel/calendario';

/** `/painel/calendario?cliente=…&view=…&anchor=…` sem os valores padrão (como o `#[Url]` do Livewire). */
export function calendarHref(state: CalendarLinkState = {}): string {
  const params = new URLSearchParams();
  if (state.cliente) params.set('cliente', state.cliente);
  if (state.view && state.view !== 'mes') params.set('view', state.view);
  if (state.anchor) params.set('anchor', dayKey(state.anchor));
  if (state.status && state.status !== CALENDAR_FILTER_ALL) params.set('status', state.status);
  if (state.type && state.type !== CALENDAR_FILTER_ALL) params.set('type', state.type);
  if (state.accountId) params.set('accountId', state.accountId);
  if (state.campaignId) params.set('campaignId', state.campaignId);
  const search = params.toString();
  return search === '' ? CALENDAR_PATH : `${CALENDAR_PATH}?${search}`;
}

/** Miniatura da primeira mídia do post (rota autenticada; nula enquanto não existe). */
export interface CalendarThumb {
  url: string | null;
  processingStatus: MediaProcessingStatus;
  isVideo: boolean;
}

/** Um post como os cartões do calendário o mostram. */
export interface CalendarPostItem {
  ulid: string;
  href: string;
  /** Dia em que o post cai no fuso do **seu** cliente (`AAAA-MM-DD`); na Grade, o da publicação. */
  dayKey: string;
  /** "18:00" no fuso do cliente do post. */
  timeLabel: string;
  /** "15/03/2026 18:00" no fuso do cliente do post. */
  dateTimeLabel: string;
  /** Legenda (ou tipo) cortada em 22: o chip do mês e da semana. */
  chipText: string;
  /** Legenda (ou tipo) cortada em 60: a linha da Lista. */
  listText: string;
  typeLabel: string;
  /** "@usuário", ou "conta a definir". */
  accountLabel: string;
  statusLabel: string;
  statusClasses: string;
  clientName: string;
  /** Fuso do cliente do post, pelo rótulo amigável ("horário de Brasília"). */
  timeZoneLabel: string;
  /** Pode ser arrastado (ou reagendado pelo menu): status que se move e `posts.schedule` no cliente. */
  movable: boolean;
  thumb: CalendarThumb | null;
  mediaCount: number;
  /** Data da publicação ("15/03/2026"), a dica da Grade. */
  publishedLabel: string;
}

/**
 * Um evento do calendário (reunião, prazo, data comemorativa...) como a
 * camada de eventos o mostra (tela do webapp; no Laravel nenhuma tela lia
 * eventos, POSTS-121). Não se arrasta: muda pela página do evento.
 */
export interface CalendarEventItem {
  ulid: string;
  href: string;
  /** Dia em que o evento cai no fuso do **seu** cliente (`AAAA-MM-DD`). */
  dayKey: string;
  /** "Dia inteiro", "14:00" ou "14:00–15:30" no fuso do cliente do evento. */
  timeLabel: string;
  /** Título cortado em 22: o chip do mês e da semana. */
  chipText: string;
  /** Título cortado em 60: a linha da Lista. */
  listText: string;
  typeLabel: string;
  typeClasses: string;
  clientName: string;
  location: string | null;
}

/** Um dia da grade do mês ou da semana. */
export interface CalendarDayCell {
  key: string;
  dayNumber: number;
  isToday: boolean;
  /** Dia de outro mês nas semanas das pontas (só na visão Mês). */
  outsideMonth: boolean;
  /** "qua, 01 de abril" (cabeçalho da Lista). */
  heading: string;
  /** "quarta-feira, 1 de abril de 2026" (leitor de tela). */
  accessibleLabel: string;
}

export interface CalendarOption {
  value: string;
  label: string;
}

/** Retorno do "mover para o dia" (arrastar ou menu). */
export interface CalendarMoveData {
  ulid: string;
  dayKey: string;
  dateTimeLabel: string;
}

/**
 * Quem recebe o foco depois de "Limpar filtros" (o link some com os filtros e o formulário
 * dos filtros é recriado): a primeira lista, que passa a dizer "Todos os status".
 */
export const CLEAR_FILTERS_FOCUS_ID = 'filtro-status';
