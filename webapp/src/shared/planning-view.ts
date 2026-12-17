import type { BriefStatus } from './enums/brief-status';
import type { BriefFilter } from './rules/briefs';
import { DEFAULT_BRIEF_FILTER } from './rules/briefs';

/**
 * Endereços e formas das telas de planejamento (campanhas, briefings e
 * eventos do calendário) — só ULID, nunca id inteiro. Código puro: os
 * componentes cliente importam daqui, não de `src/server`.
 */

function withQuery(path: string, params: Record<string, string | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value) search.set(name, value);
  }
  const query = search.toString();
  return query === '' ? path : `${path}?${query}`;
}

export const CAMPAIGN_ROUTES = Object.freeze({
  list: (cliente?: string | null) => withQuery('/painel/campanhas', { cliente }),
  create: (cliente?: string | null) => withQuery('/painel/campanhas/nova', { cliente }),
  edit: (ulid: string) => `/painel/campanhas/${encodeURIComponent(ulid)}/editar`,
});

export const BRIEF_ROUTES = Object.freeze({
  list: (state: { cliente?: string | null; situacao?: BriefFilter } = {}) =>
    withQuery('/painel/briefings', {
      cliente: state.cliente,
      situacao: state.situacao === DEFAULT_BRIEF_FILTER ? null : state.situacao,
    }),
  create: (cliente?: string | null) => withQuery('/painel/briefings/novo', { cliente }),
});

export const EVENT_ROUTES = Object.freeze({
  create: (state: { cliente?: string | null; dia?: string | null } = {}) =>
    withQuery('/painel/calendario/eventos/novo', { cliente: state.cliente, dia: state.dia }),
  show: (ulid: string) => `/painel/calendario/eventos/${encodeURIComponent(ulid)}`,
});

/** Uma campanha na lista (`/painel/campanhas`). */
export interface CampaignListItem {
  ulid: string;
  name: string;
  objective: string | null;
  color: string;
  clientName: string;
  periodLabel: string;
  phaseLabel: string;
  phaseClasses: string;
  postsLabel: string;
  /** Calendário filtrado pela campanha, no mês do início (ou hoje). */
  calendarHref: string;
  editHref: string | null;
}

/** Um briefing na lista (`/painel/briefings`). */
export interface BriefListItem {
  ulid: string;
  title: string;
  body: string | null;
  status: BriefStatus;
  statusLabel: string;
  statusClasses: string;
  clientName: string;
  /** "Enviado por Gabriel Gestor em 15/03/2026 18:00" (fuso do cliente). */
  submittedLabel: string;
  /** `update` na BriefPolicy (`briefs.manage` no cliente). */
  canChangeStatus: boolean;
}

export interface PlanningOption {
  value: string;
  label: string;
}
