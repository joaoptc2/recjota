import { ContractStatus } from './enums/contract-status';
import type { LeadStatus } from './enums/lead-status';
import { QuoteStatus } from './enums/quote-status';
import { AGENCY_TIMEZONE } from './rules/agency-time';
import { COMMERCIAL_MESSAGES } from './rules/commercial/messages';
import { formatIn } from './rules/datetime';
import { documentHeaderDate, formatDocumentNumber } from './rules/document-number';
import { formatBrl } from './rules/money';

/**
 * Formas e endereços que o servidor entrega às telas do comercial (ESPEC-FASES-2-4, G.6). Código
 * puro: os componentes cliente importam daqui, não de `src/server`. Só ULID, nunca id inteiro; o
 * token do link só no instante em que é emitido ou copiado; nada de IP, hash ou trilha técnica
 * no portal.
 */

export { COMMERCIAL_MESSAGES };

// ---------------------------------------------------------------------------
// Abas do hub (A.18: um item "Comercial" com abas; decisão I1)

export const COMMERCIAL_TABS = Object.freeze([
  'orcamentos',
  'contratos',
  'contatos',
  'catalogo',
] as const);
export type CommercialTab = (typeof COMMERCIAL_TABS)[number];

export const COMMERCIAL_TAB_LABELS: Readonly<Record<CommercialTab, string>> = Object.freeze({
  orcamentos: 'Orçamentos',
  contratos: 'Contratos',
  contatos: 'Contatos',
  catalogo: 'Catálogo',
});

/** `?aba=` do hub; valor desconhecido ou ausente = "Orçamentos". */
export function parseCommercialTab(value: unknown): CommercialTab {
  return typeof value === 'string' && (COMMERCIAL_TABS as readonly string[]).includes(value)
    ? (value as CommercialTab)
    : 'orcamentos';
}

/** Abas do portal (`/portal/contratos`). */
export const PORTAL_COMMERCIAL_TABS = Object.freeze(['orcamentos', 'contratos'] as const);
export type PortalCommercialTab = (typeof PORTAL_COMMERCIAL_TABS)[number];

export function parsePortalCommercialTab(value: unknown): PortalCommercialTab {
  return value === 'contratos' ? 'contratos' : 'orcamentos';
}

// ---------------------------------------------------------------------------
// Endereços (G.6)

const enc = encodeURIComponent;

export interface CommercialHubQuery {
  aba?: CommercialTab | null;
  status?: string | null;
  q?: string | null;
  pagina?: number | null;
}

function hubHref(query: CommercialHubQuery = {}): string {
  const params = new URLSearchParams();
  if (query.aba && query.aba !== 'orcamentos') params.set('aba', query.aba);
  if (query.status) params.set('status', query.status);
  if (query.q) params.set('q', query.q);
  if (query.pagina && query.pagina > 1) params.set('pagina', String(query.pagina));
  const search = params.toString();
  return search === '' ? '/painel/comercial' : `/painel/comercial?${search}`;
}

export const COMMERCIAL_ROUTES = Object.freeze({
  hub: hubHref,
  quoteNew: (target: { clientUlid?: string | null; leadUlid?: string | null } = {}) =>
    target.clientUlid
      ? `/painel/comercial/orcamentos/novo?cliente=${enc(target.clientUlid)}`
      : target.leadUlid
        ? `/painel/comercial/orcamentos/novo?contato=${enc(target.leadUlid)}`
        : '/painel/comercial/orcamentos/novo',
  quote: (quoteUlid: string) => `/painel/comercial/orcamentos/${enc(quoteUlid)}`,
  quoteEdit: (quoteUlid: string) => `/painel/comercial/orcamentos/${enc(quoteUlid)}/editar`,
  contract: (contractUlid: string) => `/painel/comercial/contratos/${enc(contractUlid)}`,
  contractEdit: (contractUlid: string) => `/painel/comercial/contratos/${enc(contractUlid)}/editar`,
  leadNew: '/painel/comercial/contatos/novo',
  lead: (leadUlid: string) => `/painel/comercial/contatos/${enc(leadUlid)}`,
  catalogNew: '/painel/comercial/catalogo/novo',
  catalogItem: (itemUlid: string) => `/painel/comercial/catalogo/${enc(itemUlid)}`,
  settings: '/painel/configuracoes/comercial',
  /** PDF da versão do orçamento (agência). */
  quotePdf: (quoteUlid: string, version: number) =>
    `/api/comercial/orcamentos/${enc(quoteUlid)}/versoes/${version}/pdf`,
  /** Comprovante do aceite (agência). */
  quoteReceipt: (quoteUlid: string) => `/api/comercial/orcamentos/${enc(quoteUlid)}/comprovante`,
  /** PDF do contrato: o enviado ou o assinado (com a página de evidências). */
  contractPdf: (contractUlid: string, kind: 'enviado' | 'assinado') =>
    `/api/comercial/contratos/${enc(contractUlid)}/pdf?tipo=${kind}`,
  /** Anexo do aceite informado (agência). */
  acceptanceAttachment: (acceptanceUlid: string) =>
    `/api/comercial/aceites/${enc(acceptanceUlid)}/anexo`,
  /** Envio do anexo do aceite informado (fora do matcher do proxy; A.12). */
  acceptanceUpload: (quoteUlid: string) =>
    `/api/anexos/enviar?alvo=quote_acceptance&id=${enc(quoteUlid)}`,
  portal: (tab: PortalCommercialTab = 'orcamentos') =>
    tab === 'orcamentos' ? '/portal/contratos' : '/portal/contratos?aba=contratos',
  portalQuote: (quoteUlid: string) => `/portal/contratos/orcamentos/${enc(quoteUlid)}`,
  portalContract: (contractUlid: string) => `/portal/contratos/${enc(contractUlid)}`,
  portalQuotePdf: (quoteUlid: string) => `/api/portal/contratos/orcamentos/${enc(quoteUlid)}/pdf`,
  portalContractPdf: (contractUlid: string) => `/api/portal/contratos/${enc(contractUlid)}/pdf`,
  /** Páginas públicas (o token em claro só existe no envio e no "Copiar link"). */
  publicQuote: (token: string) => `/orcamento/${enc(token)}`,
  publicQuotePdf: (token: string) => `/orcamento/${enc(token)}/pdf`,
  /** Comprovante do aceite pelo link da versão aceita (C11a). */
  publicQuoteReceipt: (token: string) => `/orcamento/${enc(token)}/comprovante`,
  /** Comprovante do aceite no portal (C11a). */
  portalQuoteReceipt: (quoteUlid: string) =>
    `/api/portal/contratos/orcamentos/${enc(quoteUlid)}/comprovante`,
  publicContract: (token: string) => `/contrato/${enc(token)}`,
  publicContractPdf: (token: string) => `/contrato/${enc(token)}/pdf`,
  verify: '/verificar',
  verifyCode: (code: string) => `/verificar/${enc(code)}`,
});

// ---------------------------------------------------------------------------
// Situações (texto + cor, nunca só cor)

/** Os mesmos tons dos selos das galerias (`galleries-view.ts`): cor sempre com o texto junto. */
const TONES = Object.freeze({
  neutral:
    'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30',
  amber:
    'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/30',
  sky: 'bg-sky-50 text-sky-800 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/30',
  green:
    'bg-emerald-50 text-emerald-800 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30',
  rose: 'bg-rose-50 text-rose-800 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/30',
});

export const QUOTE_STATUS_BADGES: Readonly<Record<QuoteStatus, string>> = Object.freeze({
  draft: TONES.neutral,
  sent: TONES.sky,
  accepted: TONES.green,
  declined: TONES.rose,
  expired: TONES.amber,
  canceled: TONES.neutral,
});

export const CONTRACT_STATUS_BADGES: Readonly<Record<ContractStatus, string>> = Object.freeze({
  draft: TONES.neutral,
  awaiting_signatures: TONES.amber,
  signed: TONES.green,
  canceled: TONES.neutral,
});

export const LEAD_STATUS_BADGES: Readonly<Record<LeadStatus, string>> = Object.freeze({
  open: TONES.sky,
  converted: TONES.green,
  lost: TONES.neutral,
});

/** Rótulo em caixa alta da situação (o selo das listas: "ENVIADO", "RASCUNHO"). */
export function quoteStatusEyebrow(status: QuoteStatus): string {
  return QuoteStatus.label(status).toLocaleUpperCase('pt-BR');
}

export function contractStatusEyebrow(status: ContractStatus): string {
  return ContractStatus.label(status).toLocaleUpperCase('pt-BR');
}

// ---------------------------------------------------------------------------
// Números e códigos

/** "2026/113" ou, sem número (rascunho nunca enviado), "Rascunho". */
export function quoteNumberLabel(year: number | null, seq: number | null): string {
  return year === null || seq === null ? 'Rascunho' : formatDocumentNumber('quote', year, seq);
}

/** "2026/113 v2" (o rodapé e a referência do PDF). */
export function quoteReference(year: number | null, seq: number | null, version: number): string {
  return `${quoteNumberLabel(year, seq)} v${version}`;
}

/** "2026/045" ou "Rascunho". */
export function contractNumberLabel(year: number | null, seq: number | null): string {
  return year === null || seq === null ? 'Rascunho' : formatDocumentNumber('contract', year, seq);
}

/**
 * Código do documento a partir do SHA-256 do conteúdo, em grupos de 4 em maiúsculas:
 * "3F2A-91C0-7B1E" (3 grupos na tela; 2 no rodapé do PDF, "3F2A-91C0").
 */
export function documentCode(contentSha256: string, groups = 3): string {
  const hex = contentSha256.toUpperCase().slice(0, groups * 4);
  return hex.match(/.{1,4}/g)?.join('-') ?? '';
}

/** Alfabeto Crockford base32 (sem I, L, O, U): o código de verificação do contrato. */
export const VERIFICATION_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** "XXXX-XXXX-XXXX-XXXX" a partir dos 16 caracteres guardados. */
export function formatVerificationCode(raw: string): string {
  return raw.match(/.{1,4}/g)?.join('-') ?? raw;
}

/**
 * Código digitado ou colado → os 16 caracteres Crockford (maiúsculas, sem hífen ou espaço; I e L
 * viram 1, O vira 0, como manda o Crockford), ou `null` se não tiver o formato.
 */
export function normalizeVerificationCode(input: string | null | undefined): string | null {
  const value = (input ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
  return /^[0-9A-HJKMNP-TV-Z]{16}$/.test(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Cabeçalhos em mono e caixa alta (G.2.5, G.2.6 e o PDF da marca)

/** "ORÇAMENTO 2026/113 · v2 · 24 DEZ 2026 · VÁLIDO ATÉ 08 JAN 2027" (página do link). */
export function quotePublicEyebrow(input: {
  numberYear: number;
  numberSeq: number;
  version: number;
  issuedOn: string;
  validUntil: string;
}): string {
  return [
    `ORÇAMENTO ${formatDocumentNumber('quote', input.numberYear, input.numberSeq)}`,
    `v${input.version}`,
    documentHeaderDate(input.issuedOn),
    `VÁLIDO ATÉ ${documentHeaderDate(input.validUntil)}`,
  ].join(' · ');
}

/** "ORÇAMENTO 2026/112 · 14 SET 2026 · VÁLIDO 15 DIAS" (cabeçalho do PDF da marca). */
export function quoteDocumentHeader(input: {
  numberYear: number;
  numberSeq: number;
  issuedOn: string;
  validDays: number;
}): string {
  return [
    `ORÇAMENTO ${formatDocumentNumber('quote', input.numberYear, input.numberSeq)}`,
    documentHeaderDate(input.issuedOn),
    `VÁLIDO ${input.validDays} ${input.validDays === 1 ? 'DIA' : 'DIAS'}`,
  ].join(' · ');
}

/** "CONTRATO 2026/045 · v1 · ORÇAMENTO 2026/113 (v2)". */
export function contractPublicEyebrow(input: {
  numberYear: number;
  numberSeq: number;
  version: number;
  quoteYear: number;
  quoteSeq: number;
  quoteVersion: number;
}): string {
  return [
    `CONTRATO ${formatDocumentNumber('contract', input.numberYear, input.numberSeq)}`,
    `v${input.version}`,
    `ORÇAMENTO ${formatDocumentNumber('quote', input.quoteYear, input.quoteSeq)} (v${input.quoteVersion})`,
  ].join(' · ');
}

// ---------------------------------------------------------------------------
// Valores e datas na tela (dd/mm/aaaa em Recife; G.2)

/** "Total R$ 8.400,00" e "+ R$ 2.900,00/mês" (a segunda linha só com fee). */
export function quoteTotalLines(totals: { totalOnceCents: number; totalMonthlyCents: number }): {
  total: string;
  monthly: string | null;
} {
  return {
    total: `Total ${formatBrl(totals.totalOnceCents)}`,
    monthly: totals.totalMonthlyCents > 0 ? `+ ${formatBrl(totals.totalMonthlyCents)}/mês` : null,
  };
}

/** Data `AAAA-MM-DD` → "dd/mm/aaaa". */
export function calendarDateBr(date: string): string {
  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year}`;
}

/** Instante → "dd/mm/aaaa" em Recife. */
export function agencyDateBr(date: Date): string {
  return formatIn(date, 'dd/MM/yyyy', AGENCY_TIMEZONE);
}

/** Instante → "dd/mm/aaaa às HH:mm" em Recife. */
export function agencyDateTimeBr(date: Date): { date: string; time: string } {
  return {
    date: formatIn(date, 'dd/MM/yyyy', AGENCY_TIMEZONE),
    time: formatIn(date, 'HH:mm', AGENCY_TIMEZONE),
  };
}
