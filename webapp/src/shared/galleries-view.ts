import type { GalleryCommentShortcut } from './enums/gallery-comment-shortcut';
import type { GalleryMode } from './enums/gallery-mode';
import type { GalleryProofStatus } from './enums/gallery-proof-status';
import type { GalleryReviewerRole } from './enums/gallery-reviewer-role';
import { GalleryStatus } from './enums/gallery-status';
import { BAD_RESPONSE_MESSAGE, type ConnectionMessages } from './rules/connection';
import { formatIn } from './rules/datetime';
import {
  canAddToSelection,
  extrasOf,
  GALLERY_MESSAGES,
  selectionCounterText,
  shortWeekdayDate,
} from './rules/galleries';

/**
 * Formas que o servidor entrega às telas das galerias (ESPEC-FASES-2-4, F.6) e os endereços
 * (`GALLERY_ROUTES`). Código puro: os componentes cliente importam daqui, não de `src/server`.
 * Só ULID, nunca id inteiro; o token do link só no instante em que é emitido ou copiado; o PIN
 * nunca vem junto do link.
 */

export { GALLERY_MESSAGES };

// ---------------------------------------------------------------------------
// Abas e filtros

export const GALLERY_TABS = Object.freeze([
  'fotos',
  'pessoas',
  'escolha',
  'entrega',
  'atividade',
  'configuracoes',
] as const);
export type GalleryTab = (typeof GALLERY_TABS)[number];

export const GALLERY_TAB_LABELS: Readonly<Record<GalleryTab, string>> = Object.freeze({
  fotos: 'Fotos',
  pessoas: 'Pessoas',
  escolha: 'Escolha',
  entrega: 'Entrega',
  atividade: 'Atividade',
  configuracoes: 'Configurações',
});

/** `?aba=` da página da galeria; valor desconhecido ou ausente = "Fotos". */
export function parseGalleryTab(value: unknown): GalleryTab {
  return typeof value === 'string' && (GALLERY_TABS as readonly string[]).includes(value)
    ? (value as GalleryTab)
    : 'fotos';
}

/**
 * Filtro de situação da lista: as situações e o calculado "Link expirado" (prazo vencido sem a
 * escolha enviada; ESPEC-FASE-5, G.5). O valor na URL continua `prazo_vencido`.
 */
export const GALLERY_DEADLINE_PASSED_FILTER = 'prazo_vencido';
export type GalleryStatusFilter = GalleryStatus | typeof GALLERY_DEADLINE_PASSED_FILTER;

export const GALLERY_STATUS_FILTERS: readonly GalleryStatusFilter[] = Object.freeze([
  ...GalleryStatus.values,
  GALLERY_DEADLINE_PASSED_FILTER,
]);

/** `?status=` da lista; valor desconhecido = todas (`null`). */
export function parseGalleryStatusFilter(value: unknown): GalleryStatusFilter | null {
  return typeof value === 'string' && (GALLERY_STATUS_FILTERS as readonly string[]).includes(value)
    ? (value as GalleryStatusFilter)
    : null;
}

export function galleryStatusFilterLabel(filter: GalleryStatusFilter): string {
  return filter === GALLERY_DEADLINE_PASSED_FILTER ? 'Link expirado' : GalleryStatus.label(filter);
}

// ---------------------------------------------------------------------------
// Endereços (F.6.1)

export interface GalleryListQuery {
  cliente?: string | null;
  status?: GalleryStatusFilter | null;
  pagina?: number | null;
}

/** Variantes servidas a quem tem sessão (agência e portal). `arquivo` = o original ou a editada. */
export type GalleryItemVariant = 'grade' | 'prova' | 'arquivo';
/** Variantes servidas ao visitante do link (com marca d'água). */
export type GalleryVisitorVariant = 'grade' | 'prova';

const enc = encodeURIComponent;

function listHref(query: GalleryListQuery = {}): string {
  const params = new URLSearchParams();
  if (query.cliente) params.set('cliente', query.cliente);
  if (query.status) params.set('status', query.status);
  if (query.pagina && query.pagina > 1) params.set('pagina', String(query.pagina));
  const search = params.toString();
  return search === '' ? '/painel/galerias' : `/painel/galerias?${search}`;
}

export const GALLERY_ROUTES = Object.freeze({
  /** Lista da agência (filtros Cliente e Status). */
  list: listHref,
  /** "Nova galeria", com o cliente já escolhido quando vem da página do cliente. */
  create: (clientUlid?: string | null) =>
    clientUlid ? `/painel/galerias/nova?cliente=${enc(clientUlid)}` : '/painel/galerias/nova',
  /** Página da galeria; a aba "Fotos" é a padrão e não vai na URL. */
  show: (galleryUlid: string, tab: GalleryTab = 'fotos') =>
    tab === 'fotos'
      ? `/painel/galerias/${enc(galleryUlid)}`
      : `/painel/galerias/${enc(galleryUlid)}?aba=${tab}`,
  /** Comprovante imprimível de uma rodada. */
  receipt: (galleryUlid: string, round: number) =>
    `/painel/galerias/${enc(galleryUlid)}/comprovante/${round}`,
  /** Marca padrão e logo (Configurações › Galerias). */
  settings: '/painel/configuracoes',
  /** CSV da escolha (agência). */
  selectionCsv: (galleryUlid: string) => `/api/galerias/${enc(galleryUlid)}/escolha.csv`,
  /** Prévia da marca d'água numa foto, sem gravar (`config` = JSON da marca). */
  watermarkPreview: (galleryUlid: string, itemUlid: string, configJson: string) =>
    `/api/galerias/${enc(galleryUlid)}/previa-marca?${new URLSearchParams({ item: itemUlid, config: configJson }).toString()}`,
  /** Logo da marca d'água da agência (GET e POST). */
  watermarkLogo: '/api/galerias/marca-dagua/logo',
  /** Arquivo de um item para quem tem sessão (agência e portal). */
  itemFile: (itemUlid: string, variant: GalleryItemVariant) =>
    `/api/galerias/itens/${enc(itemUlid)}/${variant}`,
  /** .zip pronto, para quem tem sessão. */
  zip: (downloadUlid: string) => `/api/galerias/entregas/${enc(downloadUlid)}`,
  /** Envio direto para a galeria (o mesmo route handler da biblioteca). */
  upload: (input: {
    clientUlid: string;
    folderUlid: string | null;
    galleryUlid: string;
    final?: boolean;
  }) => {
    const params = new URLSearchParams({ cliente: input.clientUlid });
    if (input.folderUlid) params.set('pasta', input.folderUlid);
    params.set('galeria', input.galleryUlid);
    if (input.final) params.set('papel', 'final');
    return `/api/midia/enviar?${params.toString()}`;
  },
  /** Link pessoal do visitante (o token só aparece aqui). */
  visitor: (token: string) => `/galeria/${enc(token)}`,
  /** Prova e grade do visitante, pela sessão do cookie `rjg_<pessoa>`. */
  visitorMedia: (reviewerUlid: string, itemUlid: string, variant: GalleryVisitorVariant) =>
    `/galeria/s/${enc(reviewerUlid)}/midia/${enc(itemUlid)}/${variant}`,
  /** Download de uma foto liberada (visitante). */
  visitorDownload: (reviewerUlid: string, itemUlid: string) =>
    `/galeria/s/${enc(reviewerUlid)}/baixar/${enc(itemUlid)}`,
  /** .zip pronto (visitante). */
  visitorZip: (reviewerUlid: string, downloadUlid: string) =>
    `/galeria/s/${enc(reviewerUlid)}/pacote/${enc(downloadUlid)}`,
  /** "Fotos" no portal. */
  portalList: '/portal/galerias',
  portalShow: (galleryUlid: string) => `/portal/galerias/${enc(galleryUlid)}`,
});

/** Nome do cookie de sessão do visitante (F.8.3): um por pessoa. */
export function visitorCookieName(reviewerUlid: string): string {
  return `rjg_${reviewerUlid}`;
}

// ---------------------------------------------------------------------------
// Formas das telas

/** Selo da situação, com os estados calculados do prazo e da validade. */
export interface GalleryStatusBadge {
  status: GalleryStatus;
  label: string;
  /** "Link expirado", "Prazo vencido" (com fotos liberadas) ou "Expirada" (nulo quando não se aplica). */
  timeLabel: string | null;
}

/** Linha da lista da agência. */
export interface GalleryListRow {
  ulid: string;
  title: string;
  clientUlid: string;
  clientName: string;
  mode: GalleryMode;
  badge: GalleryStatusBadge;
  itemCount: number;
  /** "12 de 25 incluídas" (nulo no modo "Só entrega"). */
  selectionLabel: string | null;
  /** Prazo para escolher, já no fuso do cliente (nulo sem prazo). */
  dueLabel: string | null;
  lastActivityLabel: string | null;
  containsPatients: boolean;
}

/** Foto ou vídeo na grade (agência, portal ou visitante): só o ULID do item, nunca o da mídia. */
export interface GalleryItemCard {
  ulid: string;
  /** "Foto 37": o número que o cliente usa para citar a foto. */
  number: number;
  kind: 'photo' | 'video';
  filename: string;
  gridUrl: string | null;
  proofUrl: string | null;
  proofStatus: GalleryProofStatus;
  highlighted: boolean;
  selected: boolean;
  /** Primeiros nomes de quem sugeriu ("Júlia sugeriu"). */
  suggestedBy: string[];
  commentCount: number;
  released: boolean;
  /** Link de download (só com a foto liberada). */
  downloadUrl: string | null;
}

/** Pessoa da galeria na aba "Pessoas" (sem token: só a situação do link). */
export interface GalleryReviewerRow {
  ulid: string;
  name: string;
  email: string | null;
  phone: string | null;
  role: GalleryReviewerRole;
  roleLabel: string;
  /** Entra pelo portal (sem link). */
  viaPortal: boolean;
  /** "Link ativo desde 12/12", "Link desativado", "Link bloqueado depois de 10 PINs errados." */
  linkLabel: string;
  linkState: 'active' | 'revoked' | 'locked' | 'portal' | 'not_issued';
  /** "Ainda não abriu" ou "Abriu em 12/12 às 14:30". */
  openedLabel: string;
}

/** Pedido de ajuste numa foto. */
export interface GalleryCommentView {
  ulid: string;
  itemUlid: string;
  authorName: string;
  shortcut: GalleryCommentShortcut | null;
  shortcutLabel: string | null;
  body: string | null;
  round: number;
  createdAtLabel: string;
  resolved: boolean;
}

/** Resumo da escolha (barra do visitante e aba "Escolha"). */
export interface GallerySelectionSummary {
  selectionVersion: number;
  selected: number;
  included: number | null;
  extras: number;
  extraTotalCents: number;
  /** "12 de 25 incluídas · 2 extras = R$ 80,00". */
  counterText: string;
  /** Sem extras e no limite: a próxima foto não entra. */
  atLimit: boolean;
  locked: boolean;
}

/** Comprovante de uma rodada (página imprimível). */
export interface GallerySubmissionView {
  ulid: string;
  round: number;
  channelLabel: string;
  submittedByName: string;
  submittedByEmail: string | null;
  submittedAtLabel: string;
  itemCount: number;
  extraCount: number;
  extraTotalCents: number;
  snapshotSha256: string;
  reopenedLabel: string | null;
  extrasPaidLabel: string | null;
  items: Array<{ number: number; filename: string; itemUlid: string }>;
}

// ---------------------------------------------------------------------------
// Rótulos das telas da agência (G9): texto sempre junto da cor

const BADGE_TONES = Object.freeze({
  neutral:
    'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30',
  amber:
    'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/30',
  sky: 'bg-sky-50 text-sky-800 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/30',
  emerald:
    'bg-emerald-50 text-emerald-800 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30',
  rose: 'bg-rose-50 text-rose-800 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/30',
});

/** Selo da situação: rótulo em texto e cor (nunca só cor). */
export const GALLERY_STATUS_BADGES: Readonly<Record<GalleryStatus, string>> = Object.freeze({
  draft: BADGE_TONES.neutral,
  open: BADGE_TONES.amber,
  submitted: BADGE_TONES.sky,
  delivered: BADGE_TONES.emerald,
  closed: BADGE_TONES.neutral,
});

/** Selo dos estados calculados ("Link expirado", "Prazo vencido", "Expirada"). */
export const GALLERY_ALERT_BADGE = BADGE_TONES.rose;
/** Selo neutro de apoio ("Paciente", "Preparando"). */
export const GALLERY_NEUTRAL_BADGE = BADGE_TONES.neutral;

/**
 * O que o tempo diz da galeria, além da situação; `null` quando nada se aplica. Prazo vencido sem
 * nada liberado = "Link expirado" (ESPEC-FASE-5, G5-D7); com fotos já liberadas (G5-D9), "Prazo
 * vencido" (a escolha travou, o link segue aberto para baixar).
 */
export function galleryTimeLabel(
  status: GalleryStatus,
  time: { expired: boolean; deadlinePassed: boolean; linkExpired: boolean },
): string | null {
  if (status === GalleryStatus.Closed || status === GalleryStatus.Draft) {
    return null;
  }
  if (time.expired) {
    return 'Expirada';
  }
  if (time.linkExpired) {
    return 'Link expirado';
  }
  return time.deadlinePassed ? 'Prazo vencido' : null;
}

/** Dias de calendário entre duas datas `AAAA-MM-DD`. */
function calendarDaysBetween(from: string, to: string): number {
  const [fy = 0, fm = 1, fd = 1] = from.split('-').map(Number);
  const [ty = 0, tm = 1, td = 1] = to.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

function localDay(date: Date, timeZone: string): string {
  return formatIn(date, 'yyyy-MM-dd', timeZone);
}

/** "sex., 15/01, 18:00": data e hora do prazo no fuso do cliente (cabeçalho, link, e-mail). */
export function galleryDueDateTimeLabel(selectionDueAt: Date, timeZone: string): string {
  return `${shortWeekdayDate(selectionDueAt, timeZone)}, ${formatIn(selectionDueAt, 'HH:mm', timeZone)}`;
}

/**
 * Prazo de escolha no cabeçalho e na lista (F.2.1-F), no fuso do cliente: "Prazo: sex., 15/01,
 * 18:00 · faltam 3 dias", "… · termina hoje"; vencido, "Link expirado — prazo vencido em sex.,
 * 15/01, 18:00" (ESPEC-FASE-5, G.5) ou, com fotos já liberadas (G5-D9), "Prazo vencido em … — a
 * escolha travou…". Só com a escolha aberta (depois de enviada o prazo não importa mais); sem
 * prazo, `null`.
 */
export function galleryDeadlineLabel(input: {
  status: GalleryStatus;
  selectionDueAt: Date | null;
  now: Date;
  timeZone: string;
  hasReleased?: boolean;
}): string | null {
  const { status, selectionDueAt, now, timeZone } = input;
  if (status !== GalleryStatus.Open || selectionDueAt === null) {
    return null;
  }
  if (selectionDueAt.getTime() <= now.getTime()) {
    const due = galleryDueDateTimeLabel(selectionDueAt, timeZone);
    return input.hasReleased === true
      ? GALLERY_MESSAGES.agencyDeadlineReleased(due)
      : GALLERY_MESSAGES.agencyLinkExpired(due);
  }
  const days = calendarDaysBetween(localDay(now, timeZone), localDay(selectionDueAt, timeZone));
  const remaining = days <= 0 ? 'termina hoje' : days === 1 ? 'falta 1 dia' : `faltam ${days} dias`;
  return `Prazo: ${galleryDueDateTimeLabel(selectionDueAt, timeZone)} · ${remaining}`;
}

/** "ESCOLHA ENVIADA · RODADA 2" (a rodada só aparece a partir da segunda escolha ou enviada). */
export function galleryEyebrow(status: GalleryStatus, round: number): string {
  const label = GalleryStatus.label(status).toLocaleUpperCase('pt-BR');
  return round > 1 || status === GalleryStatus.Submitted || status === GalleryStatus.Delivered
    ? `${label} · RODADA ${round}`
    : label;
}

/** "Ainda não abriu" (nunca "0 visitas") ou "Abriu em 12/12 às 14:30". */
export function galleryOpenedLabel(lastOpenedAt: Date | null, timeZone: string): string {
  return lastOpenedAt === null
    ? GALLERY_MESSAGES.neverOpened
    : `Abriu em ${formatIn(lastOpenedAt, "dd/MM 'às' HH:mm", timeZone)}`;
}

/** Situação do link de uma pessoa, sem o link (a aba Pessoas nunca mostra o token). */
export type GalleryLinkState = 'portal' | 'pending' | 'active' | 'revoked' | 'locked';

export function galleryLinkLabel(
  state: GalleryLinkState,
  issuedAt: Date | null,
  timeZone: string,
): string {
  switch (state) {
    case 'portal':
      return 'Entra pelo portal (sem link)';
    case 'pending':
      return 'O link sai quando a galeria for publicada';
    case 'revoked':
      return 'Link desativado';
    case 'locked':
      return GALLERY_MESSAGES.linkLockedAgency;
    default:
      return issuedAt === null
        ? 'Link ativo'
        : `Link ativo desde ${formatIn(issuedAt, 'dd/MM', timeZone)}`;
  }
}

/** "Última atividade em 12/12" para a lista (sem atividade: `null`). */
export function galleryActivityLabel(date: Date | null, timeZone: string): string | null {
  return date === null ? null : `Última atividade em ${formatIn(date, 'dd/MM', timeZone)}`;
}

/** "300 fotos", "1 foto", "Nenhuma foto". */
export function galleryItemsLabel(count: number): string {
  if (count === 0) {
    return 'Nenhuma foto';
  }
  return count === 1 ? '1 foto' : `${count.toLocaleString('pt-BR')} fotos`;
}

// ---------------------------------------------------------------------------
// Quem escolhe: link público e portal (G10; F.2.3, F.2.4 e F.6.3)

/**
 * Filtros da grade de quem escolhe ("Todas (300)", "Destaques (40)", "Escolhidas (12)", "Não
 * escolhidas", "Sugeridas (6)" para quem decide, "Liberadas" depois da liberação). Vão no endereço
 * (`?filtro=`): a grade grande pagina no servidor e o botão Voltar do navegador volta ao filtro.
 */
export const GALLERY_VIEWER_FILTERS = Object.freeze([
  'todas',
  'destaques',
  'escolhidas',
  'nao-escolhidas',
  'sugeridas',
  'liberadas',
] as const);
export type GalleryViewerFilter = (typeof GALLERY_VIEWER_FILTERS)[number];

export const GALLERY_VIEWER_FILTER_LABELS: Readonly<Record<GalleryViewerFilter, string>> =
  Object.freeze({
    todas: 'Todas',
    destaques: 'Destaques',
    escolhidas: 'Escolhidas',
    'nao-escolhidas': 'Não escolhidas',
    sugeridas: 'Sugeridas',
    liberadas: 'Liberadas',
  });

/** `?filtro=`; desconhecido ou ausente → o padrão da tela (`fallback`). */
export function parseGalleryViewerFilter(
  value: unknown,
  fallback: GalleryViewerFilter = 'todas',
): GalleryViewerFilter {
  return typeof value === 'string' && (GALLERY_VIEWER_FILTERS as readonly string[]).includes(value)
    ? (value as GalleryViewerFilter)
    : fallback;
}

/** A grade pagina só acima de 300 fotos (F.5.3), em páginas de 120. */
export const GALLERY_VIEWER_PAGINATE_ABOVE = 300;
export const GALLERY_VIEWER_PAGE_SIZE = 120;

/** Endereço da grade com o filtro e a página (a base é o link ou a página do portal). */
export function galleryViewerHref(
  base: string,
  query: { filtro?: GalleryViewerFilter | null; pagina?: number | null },
): string {
  const params = new URLSearchParams();
  if (query.filtro && query.filtro !== 'todas') params.set('filtro', query.filtro);
  if (query.pagina && query.pagina > 1) params.set('pagina', String(query.pagina));
  const search = params.toString();
  return search === '' ? base : `${base}?${search}`;
}

/** O que a tela de quem escolhe mostra agora. */
export type GalleryViewerMode =
  /** Aberta: o coração e o envio funcionam. */
  | 'selecting'
  /** Aberta, mas o prazo venceu com fotos já liberadas (G5-D9): só leitura e download. */
  | 'locked'
  /** Escolha enviada: só leitura até a agência reabrir ou liberar. */
  | 'submitted'
  /** Fotos liberadas para baixar. */
  | 'delivered';

/** Pedido de ajuste ou resposta da agência numa foto (só o primeiro nome de quem escreveu). */
export interface GalleryViewerComment {
  ulid: string;
  author: string;
  text: string;
  fromAgency: boolean;
  dateLabel: string;
}

/** Foto ou vídeo na grade de quem escolhe: só o ULID do item, nunca o da mídia nem caminho. */
export interface GalleryViewerItem {
  ulid: string;
  /** O mesmo número do CSV, do comprovante e da lista colada (ordem de entrada na galeria). */
  number: number;
  kind: 'photo' | 'video';
  filename: string;
  /** Grade e prova com marca d'água (nulos enquanto a prévia não fica pronta). */
  gridUrl: string | null;
  proofUrl: string | null;
  highlighted: boolean;
  selected: boolean;
  suggestedByMe: boolean;
  /** Primeiros nomes de quem sugeriu (só para quem decide). */
  suggestedBy: string[];
  comments: GalleryViewerComment[];
  released: boolean;
  /** Download da foto liberada (a editada, senão o original). */
  downloadUrl: string | null;
}

export interface GalleryViewerZip {
  status: 'pending' | 'ready' | 'failed';
  /** Link do .zip pronto. */
  url: string | null;
  message: string;
}

export interface GalleryViewerData {
  channel: 'link' | 'portal';
  agencyName: string;
  galleryUlid: string;
  title: string;
  message: string | null;
  /** "GALERIA · 300 FOTOS". */
  eyebrow: string;
  /** Galeria de seleção (no modo "Só entrega" não há coração nem envio). */
  selectionGallery: boolean;
  mode: GalleryViewerMode;
  role: GalleryReviewerRole;
  viewerName: string;
  /** Primeiro nome de quem envia a escolha (para quem sugere). */
  deciderName: string;
  /** Faixa do topo: "25 fotos" e "R$ 40,00" (nulos sem pacote ou sem extras). */
  packageIncluded: string | null;
  /**
   * "Seu pacote Essencial inclui 25 fotos. Cada foto extra custa R$ 60,00." (ESPEC-FASE-5, G.5):
   * o nome congelado do pacote, sem o valor total (G5-D4); nulo sem limite de fotos.
   */
  packageBanner: string | null;
  extraPrice: string | null;
  /** "sex., 15/01, 18:00" (só com a escolha aberta). */
  dueText: string | null;
  /** "15/03/2027". */
  availableUntil: string | null;
  /** Aviso fixo da situação (prazo travado, escolha enviada, reaberta com motivo). */
  notice: string | null;
  included: number | null;
  allowExtras: boolean;
  extraPriceCents: number | null;
  summary: GallerySelectionSummary;
  counts: Record<GalleryViewerFilter, number>;
  /** Filtros que esta pessoa vê, na ordem dos chips. */
  filters: GalleryViewerFilter[];
  filter: GalleryViewerFilter;
  page: number;
  totalPages: number;
  /** Base dos links dos filtros (o próprio link ou a página do portal). */
  baseHref: string;
  items: GalleryViewerItem[];
  /** As escolhidas (para a revisão antes de enviar), na ordem dos números. */
  selectedItems: Array<{ ulid: string; number: number; filename: string; gridUrl: string | null }>;
  /** Pedidos de ajuste desta rodada (o total aparece na revisão). */
  roundComments: number;
  /** A escolha enviada desta rodada (nula se ainda não houve). */
  submission: {
    byName: string;
    atLabel: string;
    byMe: boolean;
  } | null;
  /** Downloads liberados (nulo enquanto nada foi liberado). */
  delivery: {
    releasedCount: number;
    /** Vídeos liberados que vêm pelo link do master: baixam no próprio botão e não vão no .zip. */
    linkOnlyCount: number;
    /** "cerca de 410 MB" (nulo sem tamanho conhecido). */
    sizeLabel: string | null;
    zip: GalleryViewerZip | null;
    /** Quem pede o .zip recebe e-mail quando fica pronto. */
    hasEmail: boolean;
  } | null;
}

/** "GALERIA · 300 FOTOS" (o rótulo editorial do topo da grade). */
export function galleryViewerEyebrow(itemCount: number): string {
  return `GALERIA · ${galleryItemsLabel(itemCount).toLocaleUpperCase('pt-BR')}`;
}

/** "sex., 15/01, 18:00": o prazo da faixa do topo, no fuso do cliente. */
export function galleryViewerDueText(selectionDueAt: Date, timeZone: string): string {
  return galleryDueDateTimeLabel(selectionDueAt, timeZone);
}

/**
 * Antes de incluir mais uma foto: a próxima passa do pacote? `first_extra` mostra o aviso do
 * preço (uma vez por visita, F.2.3 item 6); `blocked` = galeria sem extras no limite ("Tire uma
 * foto da escolha para incluir outra").
 */
export function nextSelectionPrompt(input: {
  selected: number;
  included: number | null;
  allowExtras: boolean;
  extraPriceCents: number | null;
}): 'none' | 'first_extra' | 'blocked' {
  if (input.included === null || input.selected < input.included) {
    return 'none';
  }
  if (!input.allowExtras) {
    return 'blocked';
  }
  return input.selected === input.included ? 'first_extra' : 'none';
}

/** Resumo da escolha calculado na tela (o servidor confere de novo no envio). */
export function localSelectionSummary(
  base: Pick<GallerySelectionSummary, 'selectionVersion' | 'included' | 'locked'> & {
    allowExtras: boolean;
    extraPriceCents: number | null;
  },
  selected: number,
): GallerySelectionSummary {
  const input = {
    selected,
    included: base.included,
    allowExtras: base.allowExtras,
    priceCents: base.extraPriceCents,
  };
  const extras = extrasOf(input);
  return {
    selectionVersion: base.selectionVersion,
    selected,
    included: base.included,
    extras: extras.blocked ? 0 : extras.extras,
    extraTotalCents: extras.totalCents,
    counterText: selectionCounterText(input),
    atLimit: !canAddToSelection(input),
    locked: base.locked,
  };
}

/** Título da tela indisponível do link (o texto vem de `GALLERY_MESSAGES`). */
export function galleryUnavailableTitle(
  state: 'not_found' | 'revoked' | 'expired' | 'closed' | 'locked' | 'deadline_expired',
): string {
  switch (state) {
    case 'not_found':
      return 'Galeria não encontrada';
    case 'revoked':
      return 'Este link não vale mais';
    case 'locked':
      return 'Link bloqueado';
    case 'deadline_expired':
      return GALLERY_MESSAGES.deadlineExpiredTitle;
    default:
      return 'Galeria encerrada';
  }
}

/** A ação de quem escolhe que não chegou ao servidor (o coração volta ao que era). */
export const GALLERY_CONNECTION_MESSAGES: ConnectionMessages = Object.freeze({
  offline: GALLERY_MESSAGES.offline,
  badResponse: BAD_RESPONSE_MESSAGE,
});

/** O envio que não se confirmou: pode ter chegado (o comprovante é idempotente). */
export const GALLERY_SUBMIT_CONNECTION_MESSAGES: ConnectionMessages = Object.freeze({
  offline:
    'Sem conexão: não deu para confirmar se a escolha foi enviada. Confira a internet e atualize a página; se a escolha aparecer como enviada, não precisa repetir.',
  badResponse:
    'O servidor não respondeu direito e não deu para confirmar se a escolha foi enviada. Aguarde alguns instantes e atualize a página; se a escolha aparecer como enviada, não precisa repetir.',
});

// ---------------------------------------------------------------------------
// Polimento da Fase 2 (destaque da grade da agência)

/**
 * Texto do botão de destaque de cada foto na aba Fotos da agência: muda com o estado —
 * **★ Destaque** com a foto destacada, **☆ Destacar** sem — e o `aria-pressed` continua dizendo o
 * estado (antes o texto era o mesmo ligado e desligado, e só a cor mudava).
 */
export function highlightToggleText(highlighted: boolean): string {
  return highlighted ? '★ Destaque' : '☆ Destacar';
}

/**
 * Nome acessível do mesmo botão: o texto visível sem a estrela (o rótulo falado contém o que se
 * vê, WCAG 2.5.3) e o nome do arquivo, para distinguir as fotos da grade.
 */
export function highlightToggleName(highlighted: boolean, filename: string): string {
  return `${highlighted ? 'Destaque' : 'Destacar'}: ${filename}`;
}
