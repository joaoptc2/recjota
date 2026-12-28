import type { CommercialTab } from '../../commercial-view';
import { ContractStatus } from '../../enums/contract-status';
import { LeadStatus } from '../../enums/lead-status';
import { QuoteStatus } from '../../enums/quote-status';

/**
 * Filtros do hub Comercial (ESPEC-FASES-2-4, G.6: abas `?aba=orcamentos|contratos|contatos|
 * catalogo`, com os atalhos "Aguardando aceite", "Vencem em 3 dias", "Aguardando assinatura" e
 * "Falta a sua assinatura"). O `?status=` é um texto em pt-BR por aba; valor desconhecido vira
 * "sem filtro" (nunca erro). A busca (`?q=`) é aparada e limitada. Código puro.
 */

export const HUB_PAGE_SIZE = 20;

/** Dias do atalho "Vencem em 3 dias". */
export const EXPIRING_SOON_DAYS = 3;

export const HUB_SEARCH_MAX = 80;

export type QuoteHubFilter =
  | { kind: 'status'; status: QuoteStatus }
  | { kind: 'expiring-soon' }
  | { kind: 'all' };

export type ContractHubFilter =
  | { kind: 'status'; status: ContractStatus }
  | { kind: 'mine-to-sign' }
  | { kind: 'all' };

/** Contatos: sem filtro = os em negociação (o vazio da ESPEC é "Nenhum contato em negociação"). */
export type LeadHubFilter = { kind: 'status'; status: LeadStatus } | { kind: 'all' };

export type CatalogHubFilter =
  | { kind: 'active' }
  | { kind: 'archived' }
  /** Só os pacotes de fotos ativos (ESPEC-FASE-5, G5-D1). */
  | { kind: 'photo-packages' };

export interface HubFilterOption {
  value: string;
  label: string;
}

const QUOTE_SLUGS: Readonly<Record<string, QuoteHubFilter>> = Object.freeze({
  'aguardando-aceite': { kind: 'status', status: QuoteStatus.Sent },
  'vencem-em-3-dias': { kind: 'expiring-soon' },
  rascunho: { kind: 'status', status: QuoteStatus.Draft },
  aceito: { kind: 'status', status: QuoteStatus.Accepted },
  recusado: { kind: 'status', status: QuoteStatus.Declined },
  vencido: { kind: 'status', status: QuoteStatus.Expired },
  cancelado: { kind: 'status', status: QuoteStatus.Canceled },
});

const CONTRACT_SLUGS: Readonly<Record<string, ContractHubFilter>> = Object.freeze({
  'aguardando-assinatura': { kind: 'status', status: ContractStatus.AwaitingSignatures },
  'falta-a-sua-assinatura': { kind: 'mine-to-sign' },
  rascunho: { kind: 'status', status: ContractStatus.Draft },
  assinado: { kind: 'status', status: ContractStatus.Signed },
  cancelado: { kind: 'status', status: ContractStatus.Canceled },
});

const LEAD_SLUGS: Readonly<Record<string, LeadHubFilter>> = Object.freeze({
  perdidos: { kind: 'status', status: LeadStatus.Lost },
  'viraram-clientes': { kind: 'status', status: LeadStatus.Converted },
  todos: { kind: 'all' },
});

export const QUOTE_FILTER_OPTIONS: readonly HubFilterOption[] = Object.freeze([
  { value: '', label: 'Todos' },
  { value: 'aguardando-aceite', label: 'Aguardando aceite' },
  { value: 'vencem-em-3-dias', label: 'Vencem em 3 dias' },
  { value: 'rascunho', label: 'Rascunhos' },
  { value: 'aceito', label: 'Aceitos' },
  { value: 'recusado', label: 'Recusados' },
  { value: 'vencido', label: 'Vencidos' },
  { value: 'cancelado', label: 'Cancelados' },
]);

export const CONTRACT_FILTER_OPTIONS: readonly HubFilterOption[] = Object.freeze([
  { value: '', label: 'Todos' },
  { value: 'aguardando-assinatura', label: 'Aguardando assinatura' },
  { value: 'falta-a-sua-assinatura', label: 'Falta a sua assinatura' },
  { value: 'rascunho', label: 'Rascunhos' },
  { value: 'assinado', label: 'Assinados' },
  { value: 'cancelado', label: 'Cancelados' },
]);

export const LEAD_FILTER_OPTIONS: readonly HubFilterOption[] = Object.freeze([
  { value: '', label: 'Em negociação' },
  { value: 'perdidos', label: 'Perdidos' },
  { value: 'viraram-clientes', label: 'Viraram clientes' },
  { value: 'todos', label: 'Todos' },
]);

export const CATALOG_FILTER_OPTIONS: readonly HubFilterOption[] = Object.freeze([
  { value: '', label: 'Ativos' },
  { value: 'pacotes', label: 'Pacotes de fotos' },
  { value: 'arquivados', label: 'Arquivados' },
]);

function slug(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function parseQuoteFilter(value: unknown): QuoteHubFilter {
  return QUOTE_SLUGS[slug(value)] ?? { kind: 'all' };
}

export function parseContractFilter(value: unknown): ContractHubFilter {
  return CONTRACT_SLUGS[slug(value)] ?? { kind: 'all' };
}

export function parseLeadFilter(value: unknown): LeadHubFilter {
  return LEAD_SLUGS[slug(value)] ?? { kind: 'status', status: LeadStatus.Open };
}

export function parseCatalogFilter(value: unknown): CatalogHubFilter {
  const key = slug(value);
  if (key === 'arquivados') {
    return { kind: 'archived' };
  }
  return key === 'pacotes' ? { kind: 'photo-packages' } : { kind: 'active' };
}

/** O valor do `?status=` que a aba entende (desconhecido = ''), para manter o filtro na URL. */
export function hubStatusValue(tab: CommercialTab, value: unknown): string {
  const key = slug(value);
  const options =
    tab === 'orcamentos'
      ? QUOTE_FILTER_OPTIONS
      : tab === 'contratos'
        ? CONTRACT_FILTER_OPTIONS
        : tab === 'contatos'
          ? LEAD_FILTER_OPTIONS
          : CATALOG_FILTER_OPTIONS;
  return options.some((option) => option.value === key) ? key : '';
}

/** Busca aparada, sem controles, limitada a `HUB_SEARCH_MAX`; vazia = `null`. */
export function parseHubSearch(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const text = [...value]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code < 32 || code === 127 ? ' ' : char;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  if (text === '') {
    return null;
  }
  return [...text].slice(0, HUB_SEARCH_MAX).join('');
}

/** "2026/113" ou "113" na busca: o número do documento (ano opcional). */
export function parseDocumentNumberSearch(
  text: string | null,
): { year: number | null; seq: number } | null {
  if (text === null) {
    return null;
  }
  const match = /^(?:(\d{4})\s*\/\s*)?0*(\d{1,6})$/.exec(text.trim());
  if (match === null) {
    return null;
  }
  const seq = Number(match[2]);
  if (seq <= 0) {
    return null;
  }
  return { year: match[1] === undefined ? null : Number(match[1]), seq };
}

/** Padrão `ILIKE` com `%`, `_` e `\` escapados (a busca é texto literal). */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}
