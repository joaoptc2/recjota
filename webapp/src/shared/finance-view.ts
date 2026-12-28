import { BrDocumentKind } from './enums/br-document-kind';
import type { FinanceAccountKind } from './enums/finance-account-kind';
import type { FinanceCollectionKind } from './enums/finance-collection-kind';
import type { FinanceDirection } from './enums/finance-direction';
import type { FinanceEntryStatus } from './enums/finance-entry-status';
import type { FinanceEventType } from './enums/finance-event-type';
import type { FinanceFileKind } from './enums/finance-file-kind';
import type { FinancePaymentMethod } from './enums/finance-payment-method';
import type { FinanceRecurrenceStatus } from './enums/finance-recurrence-status';
import type { FinanceTaxRegime } from './enums/finance-tax-regime';
import { formatBrDocument, parseBrDocument } from './rules/br-document';
import type { ConnectionMessages } from './rules/connection';
import {
  addMonthsToCompetence,
  daysBetween,
  FINANCE_DISPLAY_STATUS_LABELS,
  FINANCE_MESSAGES,
  type FinanceDisplayStatus,
  formatCalendarDate,
  lastDayOfMonthOf,
  monthOf,
  weekEndOf,
} from './rules/finance';
import type { MarginPeriod, Projection, RealizedMonth } from './rules/finance-cashflow';
import { formatBps, formatBrl } from './rules/money';

/**
 * Formas que o servidor entrega às telas do financeiro (ESPEC-FASES-2-4, H.7), os endereços
 * (`FINANCE_ROUTES`), as abas e filtros e os rótulos de tela. Código puro: os componentes cliente
 * importam daqui, não de `src/server`. Só ULID, nunca id inteiro; o token do link de cobrança só
 * no instante em que é emitido ou copiado; o código Pix só na página do link e no portal (nunca
 * em lista, e-mail ou log).
 */

export { FINANCE_DISPLAY_STATUS_LABELS, FINANCE_MESSAGES, formatCalendarDate };

const enc = encodeURIComponent;

// ---------------------------------------------------------------------------
// Abas do painel (H.7, `FinanceTabs`)

export const FINANCE_TABS = Object.freeze([
  'resumo',
  'receber',
  'pagar',
  'fees',
  'fluxo',
  'margem',
  'notas',
  'exportar',
  'configuracoes',
] as const);
export type FinanceTab = (typeof FINANCE_TABS)[number];

export const FINANCE_TAB_LABELS: Readonly<Record<FinanceTab, string>> = Object.freeze({
  resumo: 'Resumo',
  receber: 'A receber',
  pagar: 'A pagar',
  fees: 'Fee mensal',
  fluxo: 'Fluxo',
  margem: 'Margem',
  notas: 'Notas',
  exportar: 'Exportar',
  configuracoes: 'Configurações',
});

/** As que ficam no menu "Mais" (o resto aparece direto na barra de abas). */
export const FINANCE_MORE_TABS: readonly FinanceTab[] = Object.freeze([
  'exportar',
  'configuracoes',
]);

/**
 * As abas que a pessoa vê (H.4 e H.2.3): quem tem `finance.view` vê todas; o gestor (só
 * `finance.receivables`) vê só **A receber** — as outras rotas respondem 403.
 */
export function financeTabsFor(access: {
  canViewAll: boolean;
  canReceivables: boolean;
}): FinanceTab[] {
  if (access.canViewAll) {
    return [...FINANCE_TABS];
  }
  return access.canReceivables ? ['receber'] : [];
}

/** A aba de entrada do Financeiro: Resumo, ou A receber para o gestor (redireciona). */
export function financeHomeTab(access: {
  canViewAll: boolean;
  canReceivables: boolean;
}): FinanceTab | null {
  if (access.canViewAll) return 'resumo';
  return access.canReceivables ? 'receber' : null;
}

// ---------------------------------------------------------------------------
// Filtros do A receber e do A pagar

export const FINANCE_DUE_FILTERS = Object.freeze(['vencidos', 'semana', 'mes', 'todos'] as const);
export type FinanceDueFilter = (typeof FINANCE_DUE_FILTERS)[number];

export const FINANCE_DUE_FILTER_LABELS: Readonly<Record<FinanceDueFilter, string>> = Object.freeze({
  vencidos: 'Vencidos',
  semana: 'Esta semana',
  mes: 'Este mês',
  todos: 'Todos',
});

/** `?filtro=`; desconhecido ou ausente → "Todos". */
export function parseFinanceDueFilter(value: unknown): FinanceDueFilter {
  return typeof value === 'string' && (FINANCE_DUE_FILTERS as readonly string[]).includes(value)
    ? (value as FinanceDueFilter)
    : 'todos';
}

/**
 * O recorte do vencimento de cada filtro (calendário de Recife): **Vencidos** = antes de hoje;
 * **Esta semana** = de hoje até domingo; **Este mês** = de hoje até o fim do mês; **Todos** = sem
 * recorte. Só títulos em aberto entram nos três primeiros (a consulta confere a situação).
 */
export function financeDueRange(
  filter: FinanceDueFilter,
  today: string,
): { dueBefore: string | null; dueFrom: string | null; dueTo: string | null } {
  switch (filter) {
    case 'vencidos':
      return { dueBefore: today, dueFrom: null, dueTo: null };
    case 'semana':
      return { dueBefore: null, dueFrom: today, dueTo: weekEndOf(today) };
    case 'mes':
      return { dueBefore: null, dueFrom: today, dueTo: lastDayOfMonthOf(today) };
    default:
      return { dueBefore: null, dueFrom: null, dueTo: null };
  }
}

export interface FinanceListQuery {
  filtro?: FinanceDueFilter | null;
  cliente?: string | null;
  pagina?: number | null;
}

function listHref(base: string, query: FinanceListQuery = {}): string {
  const params = new URLSearchParams();
  if (query.filtro && query.filtro !== 'todos') params.set('filtro', query.filtro);
  if (query.cliente) params.set('cliente', query.cliente);
  if (query.pagina && query.pagina > 1) params.set('pagina', String(query.pagina));
  const search = params.toString();
  return search === '' ? base : `${base}?${search}`;
}

// ---------------------------------------------------------------------------
// Portal (H.2.6)

export const FINANCE_PORTAL_TABS = Object.freeze(['aberto', 'pagos', 'notas'] as const);
export type FinancePortalTab = (typeof FINANCE_PORTAL_TABS)[number];

export const FINANCE_PORTAL_TAB_LABELS: Readonly<Record<FinancePortalTab, string>> = Object.freeze({
  aberto: 'Em aberto',
  pagos: 'Pagos',
  notas: 'Notas fiscais',
});

/** `?aba=` do portal; desconhecido ou ausente → "Em aberto". */
export function parseFinancePortalTab(value: unknown): FinancePortalTab {
  return typeof value === 'string' && (FINANCE_PORTAL_TABS as readonly string[]).includes(value)
    ? (value as FinancePortalTab)
    : 'aberto';
}

/** Os pagos aparecem no portal por 12 meses. */
export const FINANCE_PORTAL_PAID_MONTHS = 12;

// ---------------------------------------------------------------------------
// Endereços (H.7)

/** Alvos do envio de arquivo (`POST /api/anexos/enviar`, A.12). */
export type FinanceAttachmentTarget = 'finance_entry' | 'finance_invoice';

export const FINANCE_ROUTES = Object.freeze({
  /** Resumo (o gestor é redirecionado para A receber). */
  summary: '/painel/financeiro',
  receivables: (query: FinanceListQuery = {}) => listHref('/painel/financeiro/receber', query),
  payables: (query: FinanceListQuery = {}) => listHref('/painel/financeiro/pagar', query),
  /** **Novo a receber** / **Novo a pagar**, com o cliente já escolhido quando vem dele. */
  newEntry: (direction: FinanceDirection, clientUlid?: string | null) => {
    const params = new URLSearchParams({
      tipo: direction === 'receivable' ? 'receber' : 'pagar',
    });
    if (clientUlid) params.set('cliente', clientUlid);
    return `/painel/financeiro/novo?${params.toString()}`;
  },
  entry: (entryUlid: string) => `/painel/financeiro/titulos/${enc(entryUlid)}`,
  fees: '/painel/financeiro/fees',
  fee: (recurrenceUlid: string) => `/painel/financeiro/fees/${enc(recurrenceUlid)}`,
  cashflow: '/painel/financeiro/fluxo',
  margin: '/painel/financeiro/margem',
  invoices: '/painel/financeiro/notas',
  export: '/painel/financeiro/exportar',
  settings: '/painel/financeiro/configuracoes',
  /** CSV para o contador. */
  exportCsv: (query: { de: string; ate: string; tipo: 'movimentos' | 'titulos' }) =>
    `/api/financeiro/exportar?${new URLSearchParams(query).toString()}`,
  /** Arquivo de título ou de nota, para a agência (policy do arquivo). */
  file: (fileUlid: string) => `/api/financeiro/arquivos/${enc(fileUlid)}`,
  /** Envio de comprovante, boleto ou nota pela rota única de anexos. */
  upload: (target: FinanceAttachmentTarget, ownerUlid: string, kind: FinanceFileKind) =>
    `/api/anexos/enviar?${new URLSearchParams({ alvo: target, id: ownerUlid, tipo: kind }).toString()}`,
  /** "Pagamentos" no portal (só client_admin). */
  portalList: (tab: FinancePortalTab = 'aberto') =>
    tab === 'aberto' ? '/portal/pagamentos' : `/portal/pagamentos?aba=${tab}`,
  portalShow: (entryUlid: string) => `/portal/pagamentos/${enc(entryUlid)}`,
  portalFile: (entryUlid: string, fileUlid: string) =>
    `/portal/pagamentos/${enc(entryUlid)}/arquivo/${enc(fileUlid)}`,
  /** Link de cobrança sem conta (o token só aparece aqui). */
  pay: (token: string) => `/pagar/${enc(token)}`,
  payFile: (token: string, fileUlid: string) => `/pagar/${enc(token)}/arquivo/${enc(fileUlid)}`,
});

/** Título da página do link (a prévia do WhatsApp não mostra valor nem nome, H.9). */
export const FINANCE_PUBLIC_PAGE_TITLE = 'Cobrança — RecJota';

// ---------------------------------------------------------------------------
// Rótulos: texto sempre junto da cor (Vencido em REC RED, Pago em verde com ícone)

const BADGE_TONES = Object.freeze({
  neutral:
    'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30',
  amber:
    'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/30',
  emerald:
    'bg-emerald-50 text-emerald-800 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30',
  /** REC RED (o único acento, escala `brand` do tema): vencido, sempre com o texto. */
  rec: 'bg-brand-50 text-brand-700 ring-brand-600/20 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-400/30',
});

export const FINANCE_DISPLAY_STATUS_BADGES: Readonly<Record<FinanceDisplayStatus, string>> =
  Object.freeze({
    canceled: BADGE_TONES.neutral,
    paid: BADGE_TONES.emerald,
    overdue_partial: BADGE_TONES.rec,
    overdue: BADGE_TONES.rec,
    partial: BADGE_TONES.amber,
    open: BADGE_TONES.neutral,
  });

const MONTHS_LOWER = Object.freeze([
  'jan',
  'fev',
  'mar',
  'abr',
  'mai',
  'jun',
  'jul',
  'ago',
  'set',
  'out',
  'nov',
  'dez',
] as const);

/** "jan/2027" a partir da competência (ou de qualquer data do mês). */
export function competenceLabel(date: string): string {
  const month = monthOf(date);
  return `${MONTHS_LOWER[Number(month.slice(5, 7)) - 1]}/${month.slice(0, 4)}`;
}

/** "10/01" de uma data `AAAA-MM-DD`. */
export function shortCalendarDate(date: string): string {
  return formatCalendarDate(date).slice(0, 5);
}

function daysWord(days: number): string {
  return days === 1 ? '1 dia' : `${days} dias`;
}

/**
 * Atraso curto da lista do Resumo ("há 5 dias", "ontem"); no prazo, `null` — o dia do
 * vencimento ainda não é atraso.
 */
export function overdueText(dueOn: string, today: string): string | null {
  const late = daysBetween(dueOn, today);
  if (late <= 0) return null;
  return late === 1 ? 'ontem' : `há ${daysWord(late)}`;
}

/** Cartão do portal: "Vence em 3 dias (10/01)", "Vence hoje (10/01)", "Venceu há 5 dias (02/01)". */
export function portalDueText(dueOn: string, today: string): string {
  const days = daysBetween(today, dueOn);
  const date = shortCalendarDate(dueOn);
  if (days === 0) return `Vence hoje (${date})`;
  if (days === 1) return `Vence amanhã (${date})`;
  if (days > 1) return `Vence em ${days} dias (${date})`;
  return days === -1 ? `Venceu ontem (${date})` : `Venceu há ${daysWord(-days)} (${date})`;
}

/** Página do link: "Vence em 10/01/2027" ou "Venceu em 10/01/2027 (há 5 dias)". */
export function publicDueText(dueOn: string, today: string): string {
  const late = overdueText(dueOn, today);
  const date = formatCalendarDate(dueOn);
  return late === null ? `Vence em ${date}` : `Venceu em ${date} (${late})`;
}

/** "COBRANÇA 2026/0123" (o rótulo editorial da página do link). */
export function chargeEyebrow(code: string): string {
  return `COBRANÇA ${code}`;
}

/** "Parcela 2 de 3", "Sinal (1 de 3)"; título sem parcelas, `null`. */
export function installmentLabel(input: {
  number: number | null;
  count: number | null;
  isDownPayment?: boolean;
}): string | null {
  if (input.number === null || input.count === null || input.count <= 1) return null;
  return input.isDownPayment
    ? `Sinal (${input.number} de ${input.count})`
    : `Parcela ${input.number} de ${input.count}`;
}

/** Resumo vivo do recebimento (`aria-live`): "Abate R$ 1.000,00 · o título fica PAGO." */
export function paymentSummaryText(principalCents: number, remainingCents: number): string {
  return remainingCents <= 0
    ? `Abate ${formatBrl(principalCents)} · o título fica PAGO.`
    : `Abate ${formatBrl(principalCents)} · faltam ${formatBrl(remainingCents)}.`;
}

/**
 * Segunda linha do recebimento no detalhe do título: "Itaú PJ · juros R$ 12,00 · Marina · estorno:
 * …". Sem a conta para quem não vê as contas (o gestor, F415-05); vazia quando não há nada a dizer.
 */
export function paymentDetailsText(
  payment: Pick<
    FinancePaymentRow,
    'accountName' | 'chargesCents' | 'discountCents' | 'recordedByName' | 'voidReason'
  >,
): string {
  return [
    payment.accountName,
    payment.chargesCents > 0 ? `juros ${formatBrl(payment.chargesCents)}` : null,
    payment.discountCents > 0 ? `desconto ${formatBrl(payment.discountCents)}` : null,
    payment.recordedByName,
    payment.voidReason !== null ? `estorno: ${payment.voidReason}` : null,
  ]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ');
}

/** No cartão: "Vence com a fatura do cartão em 10/01/2027." */
export function cardDueText(dueOn: string): string {
  return `Vence com a fatura do cartão em ${formatCalendarDate(dueOn)}.`;
}

/** Prévia do Pix: "No app do banco do cliente vai aparecer: RECJOTA COMUNICACAO LTDA · RECIFE." */
export function pixReceiverPreview(merchantName: string, merchantCity: string): string {
  return `No app do banco do cliente vai aparecer: ${merchantName} · ${merchantCity}.`;
}

function joinWithAnd(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;
}

/**
 * Prévia do fee (H.2.2-B): "Vão ser criadas agora: jan/2027 (vence 10/01/2027) e fev/2027 (vence
 * 10/02/2027). As próximas saem sozinhas todo mês, 2 meses antes."
 */
export function recurrencePreviewText(
  items: ReadonlyArray<{ competence: string; dueOn: string }>,
  monthsAhead: number,
): string {
  const ahead =
    monthsAhead === 0
      ? 'no próprio mês'
      : monthsAhead === 1
        ? '1 mês antes'
        : `${monthsAhead} meses antes`;
  const next = `As próximas saem sozinhas todo mês, ${ahead}.`;
  if (items.length === 0) {
    return `Nenhuma parcela sai agora. ${next}`;
  }
  const list = items.map(
    (item) => `${competenceLabel(item.competence)} (vence ${formatCalendarDate(item.dueOn)})`,
  );
  const verb = items.length === 1 ? 'Vai ser criada agora' : 'Vão ser criadas agora';
  return `${verb}: ${joinWithAnd(list)}. ${next}`;
}

/** Prévia do reajuste: "R$ 3.000,00 → R$ 3.138,60". */
export function adjustmentPreviewText(fromCents: number, toCents: number): string {
  return `${formatBrl(fromCents)} → ${formatBrl(toCents)}`;
}

/** "Reajuste em mar/2027" (faixa do fee) a partir da competência do reajuste. */
export function adjustmentBannerText(competence: string): string {
  return `Reajuste em ${competenceLabel(competence)}`;
}

/** As competências de um intervalo de meses (para a tabela do realizado). */
export function competenceRange(from: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => addMonthsToCompetence(monthOf(from), index));
}

// ---------------------------------------------------------------------------
// Estados vazios: dizem o próximo passo (H.7)

export const FINANCE_EMPTY_STATES = Object.freeze({
  firstRunTitle: 'Seu financeiro começa aqui.',
  firstRunBody:
    'Cadastre a conta PJ onde o dinheiro entra e a chave Pix que vai nas cobranças. Depois, crie o fee mensal de cada cliente.',
  receivables: 'Nenhum título em aberto. Crie um fee mensal ou um lançamento a receber.',
  payables: 'Nada a pagar por aqui. Lance as despesas do mês para ver o fluxo de caixa.',
  cashflowNoBalance:
    'O fluxo de caixa precisa do saldo de cada conta numa data. Informe em Configurações → Contas.',
  marginEmpty: 'Ainda não há recebimentos neste período.',
  invoicesEmpty:
    'Nenhum recebimento sem nota. Quando um título for pago, ele aparece aqui até você registrar a nota.',
  portalOpen:
    'Nada em aberto. Quando a RecJota lançar uma cobrança, ela aparece aqui com o Pix pronto.',
  portalPaid: 'Os pagamentos confirmados aparecem aqui, com a nota fiscal.',
  portalInvoices: 'As notas fiscais emitidas aparecem aqui, para baixar em PDF.',
  pendingInstallments:
    'Nenhuma parcela aguardando data. As parcelas "na entrega" dos orçamentos aceitos aparecem aqui.',
});

/** "indisponível" (saldo sem conta informada, margem sem despesa ligada): nunca zero. */
export const FINANCE_UNAVAILABLE = 'indisponível';

/** "Você tem 2 pagamentos em aberto" (cartão do "Seu painel" do portal). */
export function portalOpenPaymentsText(count: number): string {
  return count === 1 ? 'Você tem 1 pagamento em aberto' : `Você tem ${count} pagamentos em aberto`;
}

// ---------------------------------------------------------------------------
// Conexão: o recebimento é idempotente, então "pode ter chegado" não pede para repetir às cegas

export const FINANCE_PAYMENT_CONNECTION_MESSAGES: ConnectionMessages = Object.freeze({
  offline:
    'Sem conexão: não deu para confirmar se o recebimento foi registrado. Confira a internet e atualize a página; se ele aparecer no título, não precisa repetir.',
  badResponse:
    'O servidor não respondeu direito e não deu para confirmar se o recebimento foi registrado. Aguarde alguns instantes e atualize a página; se ele aparecer no título, não precisa repetir.',
});

/** "Já paguei" sem conexão (a página pública e o portal). */
export const FINANCE_PAYER_CONNECTION_MESSAGES: ConnectionMessages = Object.freeze({
  offline:
    'Sem conexão: não deu para avisar a RecJota. Confira a internet e toque em "Avisar que paguei" de novo.',
  badResponse:
    'Não deu para confirmar o aviso agora. Aguarde alguns instantes e tente de novo; se preferir, avise pelo WhatsApp.',
});

// ---------------------------------------------------------------------------
// Formas das telas

/** Cartões do Resumo (H.2.2-A); `null` = "indisponível". */
export interface FinanceSummaryView {
  /** "Hoje" de Recife (`AAAA-MM-DD`) em que o resumo foi montado. */
  today: string;
  /** Domingo da semana (o fim de "A receber até domingo"). */
  weekEnd: string;
  /** Nenhuma conta e nenhum título ainda: "Seu financeiro começa aqui." (H.2.1). */
  firstRun: boolean;
  dueThisWeek: { amountCents: number; count: number };
  overdue: { amountCents: number; clientCount: number };
  companyBalanceCents: number | null;
  withoutInvoiceCount: number;
  dueThisWeekRows: FinanceReceivableRow[];
  overdueRows: FinanceReceivableRow[];
}

/** Linha do A receber (agência). */
export interface FinanceReceivableRow {
  ulid: string;
  code: string | null;
  clientUlid: string | null;
  clientName: string;
  description: string;
  installment: string | null;
  dueOn: string;
  /** "10/01". */
  dueLabel: string;
  /** "há 5 dias" (nulo no prazo). */
  overdueLabel: string | null;
  amountCents: number;
  paidCents: number;
  balanceCents: number;
  displayStatus: FinanceDisplayStatus;
  statusLabel: string;
  /** Quem vê pode **Cobrar** (finance.receivables) e **Registrar recebimento** (finance.manage). */
  canCollect: boolean;
  canRegisterPayment: boolean;
}

/** Linha do A pagar. */
export interface FinancePayableRow {
  ulid: string;
  counterpartyName: string | null;
  clientName: string | null;
  categoryName: string;
  description: string;
  dueOn: string;
  dueLabel: string;
  amountCents: number;
  paidCents: number;
  displayStatus: FinanceDisplayStatus;
  statusLabel: string;
}

/** Recebimento ou pagamento no detalhe do título. */
export interface FinancePaymentRow {
  ulid: string;
  paidOn: string;
  cashCents: number;
  principalCents: number;
  chargesCents: number;
  discountCents: number;
  method: FinancePaymentMethod;
  methodLabel: string;
  /** Conta do caixa; `null` para quem não vê as contas (o gestor, F415-05). */
  accountName: string | null;
  recordedByName: string | null;
  voided: boolean;
  voidReason: string | null;
}

/** Arquivo (comprovante, boleto, nota). */
export interface FinanceFileRow {
  ulid: string;
  kind: FinanceFileKind;
  kindLabel: string;
  originalName: string;
  sizeLabel: string;
  visibleToClient: boolean;
  url: string;
}

/** Registro do histórico de cobrança. */
export interface FinanceCollectionRow {
  kind: FinanceCollectionKind;
  kindLabel: string;
  atLabel: string;
  actorName: string | null;
  message: string | null;
}

/** Linha do histórico (`finance_events`). */
export interface FinanceEventRow {
  event: FinanceEventType;
  eventLabel: string;
  atLabel: string;
  actorLabel: string;
  reason: string | null;
}

/** Detalhe do título (agência). */
export interface FinanceEntryDetailView {
  ulid: string;
  direction: FinanceDirection;
  status: FinanceEntryStatus;
  displayStatus: FinanceDisplayStatus;
  statusLabel: string;
  code: string | null;
  clientUlid: string | null;
  clientName: string | null;
  counterpartyName: string | null;
  categoryName: string;
  accountName: string | null;
  description: string;
  /** Observação interna (só agência). */
  notes: string | null;
  jobLabel: string | null;
  competence: string;
  competenceLabel: string;
  dueOn: string;
  amountCents: number;
  paidCents: number;
  balanceCents: number;
  installment: string | null;
  lockVersion: number;
  invoiceNumber: string | null;
  invoiceWaivedReason: string | null;
  remindersPaused: boolean;
  remindersSnoozedUntil: string | null;
  payments: FinancePaymentRow[];
  files: FinanceFileRow[];
  collections: FinanceCollectionRow[];
  events: FinanceEventRow[];
  /**
   * Título das fotos extras de uma galeria (ESPEC-FASE-5, G.5): "Origem: galeria 'Sessão
   * consultório' (rodada 2)" e o endereço de **Abrir galeria** — nulo para quem não vê a galeria.
   */
  galleryOrigin: { label: string; href: string | null } | null;
  /** O que quem vê pode fazer (as policies, conferidas de novo em cada caso de uso). */
  can: {
    update: boolean;
    cancel: boolean;
    reopen: boolean;
    registerPayment: boolean;
    voidPayment: boolean;
    manageInvoice: boolean;
    collect: boolean;
    recordContact: boolean;
    manageFiles: boolean;
  };
}

/** "Origem: galeria 'Sessão consultório' (rodada 2)" (sem a rodada quando ela não é conhecida). */
export function financeGalleryOriginLabel(title: string, round: number | null): string {
  return `Origem: galeria '${title}'${round === null ? '' : ` (rodada ${round})`}`;
}

/** O bloco do Pix (página do link e portal): o código só aqui. */
export interface FinancePixBlockData {
  brcode: string;
  /** SVG do QR montado no servidor (fundo branco fixo). */
  qrSvg: string;
  amountCents: number;
  merchantName: string;
  /**
   * CNPJ da agência para conferir no app do banco (Configurações › Comercial, formatado); `null`
   * enquanto não houver um válido cadastrado: a linha do recebedor mostra só o nome.
   */
  receiverDocument: string | null;
}

/** Boleto do banco (só `https:`). */
export interface FinanceBoletoData {
  url: string | null;
  /** "bb.com.br" no botão. */
  host: string | null;
  line: string | null;
  /** PDF do boleto, quando enviado (visível ao cliente). */
  fileUrl: string | null;
}

/** O que a página `/pagar/<token>` mostra (H.2.5 e H.9): nada além disto. */
export type FinanceChargePageState = 'open' | 'paid' | 'canceled' | 'unavailable' | 'rate_limited';

export interface FinanceChargePageData {
  state: FinanceChargePageState;
  agencyName: string;
  code: string;
  clientDisplayName: string;
  description: string;
  /** O saldo (o valor do Pix). */
  balanceCents: number;
  dueText: string;
  paidOnLabel: string | null;
  pix: FinancePixBlockData | null;
  boleto: FinanceBoletoData | null;
  files: Array<{ ulid: string; kindLabel: string; url: string }>;
  invoicePdfUrl: string | null;
  whatsAppUrl: string | null;
}

/** Cartão do portal (H.2.6). */
export interface FinancePortalPaymentCard {
  ulid: string;
  description: string;
  amountCents: number;
  balanceCents: number;
  dueText: string;
  displayStatus: FinanceDisplayStatus;
  statusLabel: string;
  paidOnLabel: string | null;
  invoicePdfUrl: string | null;
}

/** Conta nas Configurações. */
export interface FinanceAccountRow {
  ulid: string;
  name: string;
  kind: FinanceAccountKind;
  kindLabel: string;
  isBusiness: boolean;
  /** `null` = "indisponível" (sem saldo inicial) ou cartão. */
  balanceCents: number | null;
  archived: boolean;
  lockVersion: number;
}

/** Fee na lista. */
export interface FinanceRecurrenceRow {
  ulid: string;
  clientUlid: string;
  clientName: string;
  description: string;
  status: FinanceRecurrenceStatus;
  statusLabel: string;
  currentAmountCents: number | null;
  /** "Vence todo dia 10" / "Vence no último dia do mês". */
  dueDayLabel: string;
  nextCompetenceLabel: string | null;
  adjustmentLabel: string | null;
}

/**
 * "Vence todo dia 10", "Vence no último dia do mês" (31), "Vence todo dia 10 do mês seguinte"
 * (no mês seguinte ao do serviço).
 */
export function dueDayLabel(dueDay: number, dueMonthOffset: number): string {
  if (dueDay >= 31) {
    return dueMonthOffset === 1
      ? 'Vence no último dia do mês seguinte'
      : 'Vence no último dia do mês';
  }
  return dueMonthOffset === 1
    ? `Vence todo dia ${dueDay} do mês seguinte`
    : `Vence todo dia ${dueDay}`;
}

// ---------------------------------------------------------------------------
// Consultas, fluxo, margem e exportação (passo F4-7)

/** Situação no filtro das listas A receber e A pagar (padrão: só o que está em aberto). */
export const FINANCE_STATUS_FILTERS = Object.freeze([
  'abertos',
  'pagos',
  'cancelados',
  'todos',
] as const);
export type FinanceStatusFilter = (typeof FINANCE_STATUS_FILTERS)[number];

export const FINANCE_STATUS_FILTER_LABELS: Readonly<Record<FinanceStatusFilter, string>> =
  Object.freeze({
    abertos: 'Em aberto',
    pagos: 'Pagos',
    cancelados: 'Cancelados',
    todos: 'Todas as situações',
  });

/** `?situacao=`; desconhecido ou ausente → "Em aberto". */
export function parseFinanceStatusFilter(value: unknown): FinanceStatusFilter {
  return typeof value === 'string' && (FINANCE_STATUS_FILTERS as readonly string[]).includes(value)
    ? (value as FinanceStatusFilter)
    : 'abertos';
}

/** Itens por página nas listas do financeiro. */
export const FINANCE_PAGE_SIZE = 20;

/** Uma página de lista, com o total sem filtro (vazio "nenhum ainda" × "nenhum com estes filtros"). */
export interface FinancePage<Row> {
  rows: Row[];
  page: number;
  totalPages: number;
  total: number;
  unfilteredTotal: number;
}

/** Cliente no filtro da lista (só os que a pessoa alcança). */
export interface FinanceClientOption {
  ulid: string;
  name: string;
}

/** A receber (H.7): filtros, totais do recorte e quem pode lançar. */
export interface FinanceReceivablesView extends FinancePage<FinanceReceivableRow> {
  today: string;
  filter: FinanceDueFilter;
  status: FinanceStatusFilter;
  clientUlid: string | null;
  clients: FinanceClientOption[];
  /** Saldo em aberto e quantidade do recorte inteiro (não só da página). */
  totals: { balanceCents: number; count: number };
  /** **Novo a receber** (`finance.manage`). */
  canCreate: boolean;
}

/** A pagar (H.7, só owner e admin). */
export interface FinancePayablesView extends FinancePage<FinancePayableRow> {
  today: string;
  filter: FinanceDueFilter;
  status: FinanceStatusFilter;
  totals: { balanceCents: number; count: number };
  canCreate: boolean;
}

/** "Parcelas aguardando data": parcela "na entrega" de orçamento liberado, ainda sem título. */
export interface FinancePendingInstallmentRow {
  installmentUlid: string;
  quoteUlid: string;
  /** "2026/112". */
  quoteNumberLabel: string;
  clientUlid: string;
  clientName: string;
  /** "Saldo na entrega". */
  label: string;
  /** "Entrega das fotos editadas". */
  milestoneLabel: string | null;
  amountCents: number;
  /** **Definir vencimento** (`finance.manage` no cliente). */
  canSetDueDate: boolean;
}

/** "Recebimentos sem nota" (H.5): a receber pago, sem nota e sem "Nota não exigida". */
export interface FinanceWithoutInvoiceRow {
  ulid: string;
  code: string | null;
  clientUlid: string;
  clientName: string;
  description: string;
  competenceLabel: string;
  paidOn: string | null;
  paidOnLabel: string | null;
  amountCents: number;
}

/** Nota fiscal registrada (aba Notas). */
export interface FinanceInvoiceListRow {
  ulid: string;
  number: string;
  /** "Cliente excluído" depois da exclusão LGPD. */
  clientName: string;
  issuedOn: string;
  issuedOnLabel: string;
  amountCents: number;
  status: 'issued' | 'canceled';
  statusLabel: string;
  /** Quantos títulos a nota cobre. */
  entryCount: number;
  visibleToClient: boolean;
}

/** Linha do histórico de valores do fee. */
export interface FinanceRecurrenceAmountRow {
  validFrom: string;
  /** "a partir de mar/2027". */
  validFromLabel: string;
  amountCents: number;
  reason: string | null;
}

/** Detalhe do fee (`/painel/financeiro/fees/[ulid]`). */
export interface FinanceRecurrenceDetailView {
  row: FinanceRecurrenceRow;
  startsOn: string;
  endsOn: string | null;
  monthsAhead: number;
  dueDay: number;
  dueMonthOffset: number;
  adjustmentMonth: number | null;
  /** Próxima competência de reajuste (dia 1), quando há índice e o fee não acabou. */
  nextAdjustment: string | null;
  lockVersion: number;
  amounts: FinanceRecurrenceAmountRow[];
  /** Títulos já gerados (os mais recentes primeiro). */
  entries: FinanceReceivableRow[];
  canManage: boolean;
}

/** Seção **Financeiro** na página do cliente: "A receber deste cliente" (H.7). */
export interface FinanceClientCard {
  clientUlid: string;
  open: { amountCents: number; count: number };
  overdue: { amountCents: number; count: number };
  nextDue: { dueOn: string; dueLabel: string; balanceCents: number } | null;
  recurrences: FinanceRecurrenceRow[];
  /** Títulos em aberto primeiro, pelo vencimento (até 5). */
  entries: FinanceReceivableRow[];
  contact: { name: string | null; email: string | null; phone: string | null } | null;
  /** Sem e-mail nem WhatsApp de cobrança: o aviso de `FINANCE_MESSAGES.noChargeContact`. */
  hasChargeContact: boolean;
  /** **Novo fee mensal**, **Novo a receber** (`finance.manage` no cliente). */
  canManage: boolean;
}

/** Cartão "Você tem N pagamento(s) em aberto" do "Seu painel" (só client_admin). */
export interface FinancePortalSummary {
  openCount: number;
  openCents: number;
}

/** Nota fiscal no portal (aba Notas fiscais). */
export interface FinancePortalInvoiceRow {
  ulid: string;
  number: string;
  issuedOnLabel: string;
  amountCents: number;
  /** PDF da nota visível ao cliente (rota do portal), ou `null`. */
  pdfUrl: string | null;
}

/** `/portal/pagamentos`: a aba pedida e as contagens das três. */
export interface FinancePortalView {
  tab: FinancePortalTab;
  counts: Readonly<Record<FinancePortalTab, number>>;
  payments: FinancePortalPaymentCard[];
  invoices: FinancePortalInvoiceRow[];
}

/** `/portal/pagamentos/[ulid]`: o que o cliente vê (nunca observação interna nem histórico). */
export interface FinancePortalPaymentDetail {
  card: FinancePortalPaymentCard;
  code: string | null;
  competenceLabel: string;
  installment: string | null;
  boleto: FinanceBoletoData | null;
  files: Array<{ ulid: string; kindLabel: string; url: string }>;
  invoice: { number: string; issuedOnLabel: string; pdfUrl: string | null } | null;
  /** Em aberto: mostra o Pix (montado pela cobrança) e o **Já paguei**. */
  canPay: boolean;
}

/** Fluxo de caixa (`/painel/financeiro/fluxo`, H.5 e E7). */
export interface FinanceCashflowView {
  today: string;
  /** Meses do realizado (do mais antigo ao atual). */
  realized: RealizedMonthView[];
  /** "As retiradas dos últimos 3 meses…" ou `null`. */
  drawsWarning: string | null;
  horizon: 30 | 60 | 90;
  countOverdue: boolean;
  /** `null` = "indisponível": falta o saldo de alguma conta (`FINANCE_EMPTY_STATES.cashflowNoBalance`). */
  startBalanceCents: number | null;
  projection: Projection | null;
  /** A alíquota foi informada? Sem ela, a provisão do imposto fica "indisponível". */
  taxConfigured: boolean;
  /** Regime do imposto (ESPEC-FASE-5, D-D6): ausente nas configurações vale Simples Nacional. */
  taxRegime: FinanceTaxRegime;
  /** "DAS" no Simples, "imposto" em outro regime (D-D8): só o nome mostrado muda. */
  taxName: 'DAS' | 'imposto';
  /** "E se {cliente} atrasar N dias" (0 a 90); `null` sem simulação pedida. */
  simulation: {
    clientUlid: string;
    clientName: string;
    days: number;
    projection: Projection | null;
  } | null;
  /** Clientes com algo a receber (para o seletor da simulação). */
  simulationClients: FinanceClientOption[];
}

/** Um mês do realizado, com o rótulo. */
export interface RealizedMonthView {
  month: string;
  /** "jan/2027". */
  label: string;
  incomeCents: number;
  refundCents: number;
  expenseCents: number;
  taxCents: number;
  drawCents: number;
  contributionCents: number;
  resultCents: number;
}

/** Linha da margem por cliente (regime de caixa; `null` = "indisponível", nunca 100%). */
export interface FinanceMarginRow {
  clientUlid: string;
  clientName: string;
  receivedCents: number;
  refundCents: number;
  expenseCents: number;
  marginCents: number | null;
  marginBps: number | null;
  /** "Ligue as despesas…" quando falta despesa ligada; senão `null`. */
  hint: string | null;
}

/** Margem por cliente (`/painel/financeiro/margem`). */
export interface FinanceMarginView {
  period: MarginPeriod;
  periodLabel: string;
  from: string;
  to: string;
  rows: FinanceMarginRow[];
  /** Algum recebimento no período? Sem nenhum: `FINANCE_EMPTY_STATES.marginEmpty`. */
  hasReceipts: boolean;
}

/** "23,45%" ou "-4%" a partir de pontos-base (a margem pode ser negativa). */
export function marginPercentText(bps: number): string {
  return bps < 0 ? `-${formatBps(-bps)}` : formatBps(bps);
}

/** "jan/2027" de cada mês do realizado. */
export function realizedMonthViews(months: readonly RealizedMonth[]): RealizedMonthView[] {
  return months.map((month) => ({ ...month, label: competenceLabel(month.month) }));
}

/** Nome mostrado no lugar do cliente excluído pela LGPD (H.9: `counterparty_name`). */
export const FINANCE_ERASED_CLIENT_LABEL = 'Cliente excluído';

/** O documento do tomador para "Dados para copiar" (D-D12): formatado quando válido, cru se não. */
export function invoiceTakerDocument(stored: string | null | undefined): {
  document: string | null;
  documentLabel: string | null;
  personLabel: string | null;
  documentInvalid: boolean;
} {
  const raw = (stored ?? '').trim();
  if (raw === '') {
    return { document: null, documentLabel: null, personLabel: null, documentInvalid: false };
  }
  const parsed = parseBrDocument(raw);
  if (!parsed.ok) {
    return { document: raw, documentLabel: null, personLabel: null, documentInvalid: true };
  }
  return {
    document: formatBrDocument(parsed.value),
    documentLabel: BrDocumentKind.label(parsed.kind),
    personLabel: BrDocumentKind.personLabel(parsed.kind),
    documentInvalid: false,
  };
}
