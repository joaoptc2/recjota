import type { MaterialItemKind } from '../enums/material-item-kind';
import { MaterialItemStatus } from '../enums/material-item-status';
import { MaterialRequestStatus } from '../enums/material-request-status';
import { addCalendarDays, endOfLocalDay, localDateIn } from './agency-time';
import { dueReminderStage, type ReminderStage } from './reminders';

/**
 * Pedidos de material ao cliente (ESPEC-FASE-5, frente A, A-D19 a A-D26; trilha A2) — código puro
 * (servidor e navegador). A agência monta um checklist (foto ou vídeo, ou resposta escrita), envia
 * ao cliente, e o cliente responde pelo portal, item por item. A agência confere (aceita, pede de
 * novo ou dispensa) e o pedido conclui sozinho quando todo item obrigatório foi aceito ou
 * dispensado. "Para conferir", "Em andamento" e "Atrasado" são rótulos derivados (A-D23).
 */

// ---------------------------------------------------------------------------
// Limites (FA.3 e revisão adversarial)

export const MATERIAL_TITLE_MAX = 120;
export const MATERIAL_MESSAGE_MAX = 2000;
export const MATERIAL_LABEL_MAX = 120;
export const MATERIAL_HINT_MAX = 500;
export const MATERIAL_RESPONSE_MAX = 4000;
export const MATERIAL_NOTE_MAX = 500;
/** Itens por pedido. */
export const MATERIAL_ITEMS_MAX = 30;
/** Linhas vazias do formulário de pedido novo (sem JavaScript, é o que dá para preencher). */
export const MATERIAL_FORM_BLANK_ROWS = 3;

/**
 * Limites do portal contra disco cheio (revisão adversarial; números de proteção do disco, não
 * regra de negócio, F.4): 30 arquivos por item, 200 arquivos e 5 GB por pedido, 50 arquivos por
 * pessoa por hora (`RATE_LIMITS.materialUpload`).
 */
export const MATERIAL_UPLOAD_LIMITS = Object.freeze({
  filesPerItem: 30,
  filesPerRequest: 200,
  bytesPerRequest: 5 * 1024 * 1024 * 1024,
  filesPerHour: 50,
});

/** Pasta-mãe dos arquivos dos pedidos na biblioteca do cliente (A-D22). */
export const MATERIAL_ROOT_FOLDER = 'Pedidos de material';

// ---------------------------------------------------------------------------
// Datas

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `AAAA-MM-DD` que existe no calendário? */
export function isCalendarDate(value: string): boolean {
  const match = CALENDAR_DATE.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'] as const;

/** "sex, 10/01" (dia da semana e dia/mês) de uma data `AAAA-MM-DD`; inválida → a própria. */
export function shortDueLabel(dueOn: string): string {
  const match = CALENDAR_DATE.exec(dueOn);
  if (match === null || !isCalendarDate(dueOn)) {
    return dueOn;
  }
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return `${WEEKDAYS[date.getUTCDay()]}, ${match[3]}/${match[2]}`;
}

/** "10/01/2026" de uma data `AAAA-MM-DD`; inválida → a própria. */
export function fullDueLabel(dueOn: string): string {
  const match = CALENDAR_DATE.exec(dueOn);
  return match === null ? dueOn : `${match[3]}/${match[2]}/${match[1]}`;
}

/**
 * Fim do prazo: 23:59:59 do `due_on` no fuso do cliente (revisão adversarial: com 00:00, o
 * estágio "no dia" às 09:00 já estaria depois do prazo e o lembrete do dia nunca sairia).
 */
export function materialDueAt(dueOn: string, timeZone: string): Date {
  return endOfLocalDay(dueOn, timeZone);
}

/** O prazo já passou (hoje, no fuso do cliente, é depois do `due_on`)? */
export function isPastDue(dueOn: string | null, now: Date, timeZone: string): boolean {
  if (dueOn === null || !isCalendarDate(dueOn)) {
    return false;
  }
  return localDateIn(now, timeZone) > dueOn;
}

// ---------------------------------------------------------------------------
// Lembretes do prazo (A-D24 e FA.6 com a revisão adversarial)

/** Estágios: 2 dias antes, no dia e 2 dias depois, às 09:00 no fuso do cliente. */
export const MATERIAL_REMINDER_STAGES: readonly ReminderStage[] = Object.freeze([
  { offsetDays: -2, notBeforeLocal: '09:00' },
  { offsetDays: 0, notBeforeLocal: '09:00' },
  { offsetDays: 2, notBeforeLocal: '09:00' },
]);

/** A rotina roda de hora em hora: um dia de atraso aceito cobre os fusos do Brasil. */
export const MATERIAL_REMINDER_CATCH_UP_DAYS = 1;

/** Agendador da rotina `lembrar-pedidos` (a X2 agenda; job `remind-material-requests`). */
export const MATERIAL_REMINDERS_SCHEDULER_ID = 'lembrar-pedidos';
export const MATERIAL_REMINDERS_CRON = '40 * * * *';
/** Pedidos por execução (o resto fica para a próxima hora). */
export const MATERIAL_REMINDERS_BATCH = 500;

export type MaterialReminderKind = 'before' | 'today' | 'after';

const STAGE_KIND: Readonly<Record<number, MaterialReminderKind>> = Object.freeze({
  1: 'before',
  2: 'today',
  3: 'after',
});

export function materialReminderKind(stage: number): MaterialReminderKind {
  const kind = STAGE_KIND[stage];
  if (kind === undefined) {
    throw new RangeError(`Estágio de lembrete de pedido fora da lista: ${stage}.`);
  }
  return kind;
}

/** O estágio devido agora (1, 2 ou 3) ou `null`. */
export function dueMaterialReminderStage(input: {
  now: Date;
  dueOn: string;
  timeZone: string;
  currentStage: number;
}): number | null {
  if (!isCalendarDate(input.dueOn)) {
    return null;
  }
  return dueReminderStage({
    now: input.now,
    dueAt: materialDueAt(input.dueOn, input.timeZone),
    stages: MATERIAL_REMINDER_STAGES,
    currentStage: input.currentStage,
    timeZone: input.timeZone,
    catchUpDays: MATERIAL_REMINDER_CATCH_UP_DAYS,
  });
}

/**
 * Faixa de `due_on` (datas UTC) em que algum estágio pode estar devido agora, para a consulta da
 * rotina: de 4 dias atrás (estágio +2 com 1 dia de atraso e a folga do fuso) a 3 dias à frente
 * (estágio −2 com a folga do fuso).
 */
export function materialReminderWindow(now: Date): { from: string; to: string } {
  const today = now.toISOString().slice(0, 10);
  return { from: addCalendarDays(today, -4), to: addCalendarDays(today, 3) };
}

// ---------------------------------------------------------------------------
// Situação derivada do pedido e do item

export interface MaterialItemSnapshot {
  kind: MaterialItemKind;
  required: boolean;
  status: MaterialItemStatus;
}

/** O cliente ainda precisa agir no item (nem enviou, nem disse "Não tenho isso"). */
export function isItemMissing(item: Pick<MaterialItemSnapshot, 'status'>): boolean {
  return item.status === MaterialItemStatus.Pending;
}

/** A agência já fechou o item (aceito ou dispensado). */
export function isItemClosed(item: Pick<MaterialItemSnapshot, 'status'>): boolean {
  return (
    item.status === MaterialItemStatus.Accepted || item.status === MaterialItemStatus.Dismissed
  );
}

/** O item espera a conferência da agência (enviado ou "Não tenho isso"). */
export function isItemAwaitingReview(item: Pick<MaterialItemSnapshot, 'status'>): boolean {
  return item.status === MaterialItemStatus.Sent || item.status === MaterialItemStatus.Unavailable;
}

/** Os itens que contam para "pronto" e "concluído": os obrigatórios; sem nenhum, todos. */
function decisiveItems<T extends Pick<MaterialItemSnapshot, 'required'>>(items: readonly T[]): T[] {
  const required = items.filter((item) => item.required);
  return required.length > 0 ? required : [...items];
}

/**
 * Conclusão automática (A-D23): todo item obrigatório aceito ou dispensado. Sem item obrigatório,
 * todos os itens; pedido sem item nenhum nunca conclui sozinho.
 */
export function shouldAutoComplete(items: readonly MaterialItemSnapshot[]): boolean {
  const decisive = decisiveItems(items);
  return decisive.length > 0 && decisive.every(isItemClosed);
}

/**
 * "Pronto para conferir" (A-D25): todo item obrigatório já chegou (enviado, aceito ou dispensado).
 * "Não tenho isso" não conta como enviado: a agência precisa decidir.
 */
export function isReadyForReview(items: readonly MaterialItemSnapshot[]): boolean {
  const decisive = decisiveItems(items);
  return (
    decisive.length > 0 &&
    decisive.every(
      (item) =>
        item.status === MaterialItemStatus.Sent ||
        item.status === MaterialItemStatus.Accepted ||
        item.status === MaterialItemStatus.Dismissed,
    ) &&
    items.some((item) => item.status === MaterialItemStatus.Sent)
  );
}

/** Rótulo derivado da situação do pedido (A-D23). */
export type MaterialRequestDisplay =
  | 'rascunho'
  | 'para_conferir'
  | 'atrasado'
  | 'em_andamento'
  | 'concluido'
  | 'cancelado';

export const MATERIAL_DISPLAY_LABELS: Readonly<Record<MaterialRequestDisplay, string>> =
  Object.freeze({
    rascunho: 'Rascunho',
    para_conferir: 'Para conferir',
    atrasado: 'Atrasado',
    em_andamento: 'Em andamento',
    concluido: 'Concluído',
    cancelado: 'Cancelado',
  });

/** Selos (contraste AA nos dois temas, no padrão dos selos do painel). */
export const MATERIAL_DISPLAY_CLASSES: Readonly<Record<MaterialRequestDisplay, string>> =
  Object.freeze({
    rascunho:
      'bg-slate-100 text-slate-700 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-200 dark:ring-slate-400/30',
    para_conferir:
      'bg-sky-50 text-sky-800 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-200 dark:ring-sky-400/30',
    atrasado:
      'bg-rose-50 text-rose-800 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-200 dark:ring-rose-400/30',
    em_andamento:
      'bg-amber-50 text-amber-900 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-400/30',
    concluido:
      'bg-emerald-50 text-emerald-800 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-200 dark:ring-emerald-400/30',
    cancelado:
      'bg-slate-100 text-slate-700 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-200 dark:ring-slate-400/30',
  });

export interface MaterialRequestFlags {
  /** Algum item espera a conferência da agência. */
  toReview: boolean;
  /** Prazo vencido com item obrigatório ainda sem resposta do cliente. */
  overdue: boolean;
  /** Itens sem resposta do cliente (pendentes). */
  missing: number;
  total: number;
}

export function materialRequestFlags(input: {
  status: MaterialRequestStatus;
  dueOn: string | null;
  items: readonly MaterialItemSnapshot[];
  now: Date;
  timeZone: string;
}): MaterialRequestFlags {
  const open = input.status === MaterialRequestStatus.Open;
  const missing = input.items.filter(isItemMissing).length;
  const requiredMissing = decisiveItems(input.items).some(isItemMissing);
  return {
    toReview: open && input.items.some(isItemAwaitingReview),
    overdue: open && requiredMissing && isPastDue(input.dueOn, input.now, input.timeZone),
    missing,
    total: input.items.length,
  };
}

/** Rótulo do pedido: "Para conferir" vem antes de "Atrasado" (é a agência que precisa agir). */
export function materialRequestDisplay(
  status: MaterialRequestStatus,
  flags: Pick<MaterialRequestFlags, 'toReview' | 'overdue'>,
): MaterialRequestDisplay {
  switch (status) {
    case MaterialRequestStatus.Draft:
      return 'rascunho';
    case MaterialRequestStatus.Completed:
      return 'concluido';
    case MaterialRequestStatus.Canceled:
      return 'cancelado';
    default:
      if (flags.toReview) {
        return 'para_conferir';
      }
      return flags.overdue ? 'atrasado' : 'em_andamento';
  }
}

/** Topo do pedido no portal: "Faltam 2 de 5 · até sex, 10/01" (ou "Tudo enviado"). */
export function portalProgressLabel(input: {
  missing: number;
  total: number;
  dueOn: string | null;
}): string {
  const progress =
    input.missing === 0
      ? 'Tudo respondido'
      : `Falta${input.missing === 1 ? '' : 'm'} ${input.missing} de ${input.total}`;
  return input.dueOn === null ? progress : `${progress} · até ${shortDueLabel(input.dueOn)}`;
}

// ---------------------------------------------------------------------------
// Transições

/** O cliente ainda pode mexer no item (marcar, enviar ou remover arquivo)? */
export function clientCanChangeItem(status: MaterialItemStatus): boolean {
  return (
    status === MaterialItemStatus.Pending ||
    status === MaterialItemStatus.Sent ||
    status === MaterialItemStatus.Unavailable
  );
}

export type MaterialReviewOutcome = 'accept' | 'redo' | 'dismiss';

/** A conferência da agência é possível a partir da situação atual do item? */
export function reviewAllowed(status: MaterialItemStatus, outcome: MaterialReviewOutcome): boolean {
  switch (outcome) {
    case 'accept':
      return status === MaterialItemStatus.Sent;
    case 'redo':
      return (
        status === MaterialItemStatus.Sent ||
        status === MaterialItemStatus.Unavailable ||
        status === MaterialItemStatus.Accepted
      );
    case 'dismiss':
      return (
        status === MaterialItemStatus.Pending ||
        status === MaterialItemStatus.Sent ||
        status === MaterialItemStatus.Unavailable
      );
  }
}

export const MATERIAL_REVIEW_STATUS: Readonly<Record<MaterialReviewOutcome, MaterialItemStatus>> =
  Object.freeze({
    accept: MaterialItemStatus.Accepted,
    redo: MaterialItemStatus.Pending,
    dismiss: MaterialItemStatus.Dismissed,
  });

/** Selos do item (contraste AA). */
export const MATERIAL_ITEM_CLASSES: Readonly<Record<MaterialItemStatus, string>> = Object.freeze({
  pending:
    'bg-amber-50 text-amber-900 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-400/30',
  sent: 'bg-sky-50 text-sky-800 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-200 dark:ring-sky-400/30',
  unavailable:
    'bg-rose-50 text-rose-800 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-200 dark:ring-rose-400/30',
  accepted:
    'bg-emerald-50 text-emerald-800 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-200 dark:ring-emerald-400/30',
  dismissed:
    'bg-slate-100 text-slate-700 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-200 dark:ring-slate-400/30',
});

/** Rótulo do item no portal (o cliente vê "Aguardando você", não "Pendente"). */
export function portalItemStatusLabel(status: MaterialItemStatus): string {
  switch (status) {
    case MaterialItemStatus.Pending:
      return 'Aguardando você';
    case MaterialItemStatus.Sent:
      return 'Enviado';
    case MaterialItemStatus.Unavailable:
      return 'Não tenho isso';
    case MaterialItemStatus.Accepted:
      return 'Conferido pela agência';
    case MaterialItemStatus.Dismissed:
      return 'Dispensado pela agência';
  }
}

// ---------------------------------------------------------------------------
// Lista da agência (`?situacao=`)

export const MATERIAL_FILTERS = [
  'abertos',
  'para-conferir',
  'atrasados',
  'concluidos',
  'todos',
] as const;
export type MaterialFilter = (typeof MATERIAL_FILTERS)[number];
export const DEFAULT_MATERIAL_FILTER: MaterialFilter = 'abertos';

export const MATERIAL_FILTER_LABELS: Readonly<Record<MaterialFilter, string>> = Object.freeze({
  abertos: 'Abertos',
  'para-conferir': 'Para conferir',
  atrasados: 'Atrasados',
  concluidos: 'Concluídos',
  todos: 'Todos',
});

export function parseMaterialFilter(value: unknown): MaterialFilter {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === 'string' && (MATERIAL_FILTERS as readonly string[]).includes(raw)
    ? (raw as MaterialFilter)
    : DEFAULT_MATERIAL_FILTER;
}

/** O pedido entra no filtro? ("Abertos" = rascunho e aberto.) */
export function matchesMaterialFilter(
  filter: MaterialFilter,
  status: MaterialRequestStatus,
  flags: Pick<MaterialRequestFlags, 'toReview' | 'overdue'>,
): boolean {
  switch (filter) {
    case 'abertos':
      return status === MaterialRequestStatus.Draft || status === MaterialRequestStatus.Open;
    case 'para-conferir':
      return status === MaterialRequestStatus.Open && flags.toReview;
    case 'atrasados':
      return status === MaterialRequestStatus.Open && flags.overdue;
    case 'concluidos':
      return status === MaterialRequestStatus.Completed;
    case 'todos':
      return true;
  }
}

export const MATERIAL_EMPTY_BY_FILTER: Readonly<
  Record<MaterialFilter, { title: string; body: string }>
> = Object.freeze({
  abertos: {
    title: 'Nenhum pedido de material aberto',
    body: 'Nenhum pedido de material aberto. Use Novo pedido para pedir fotos, logo ou textos ao cliente.',
  },
  'para-conferir': {
    title: 'Nada para conferir',
    body: 'Nenhum item espera a sua conferência. Quando o cliente enviar algo, o pedido aparece aqui.',
  },
  atrasados: {
    title: 'Nenhum pedido atrasado',
    body: 'Nenhum pedido passou do prazo com item faltando. Veja os abertos para acompanhar os que estão em andamento.',
  },
  concluidos: {
    title: 'Nenhum pedido concluído',
    body: 'Os pedidos com todos os itens conferidos aparecem aqui. Veja os abertos para conferir o que chegou.',
  },
  todos: {
    title: 'Nenhum pedido ainda',
    body: 'Nenhum pedido de material aberto. Use Novo pedido para pedir fotos, logo ou textos ao cliente.',
  },
});

// ---------------------------------------------------------------------------
// Endereços (só ULID)

function withQuery(path: string, params: Record<string, string | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value) search.set(name, value);
  }
  const query = search.toString();
  return query === '' ? path : `${path}?${query}`;
}

export const MATERIAL_ROUTES = Object.freeze({
  list: (state: { cliente?: string | null; situacao?: MaterialFilter } = {}) =>
    withQuery('/painel/pedidos', {
      cliente: state.cliente,
      situacao: state.situacao === DEFAULT_MATERIAL_FILTER ? null : state.situacao,
    }),
  create: (cliente?: string | null) => withQuery('/painel/pedidos/novo', { cliente }),
  show: (ulid: string) => `/painel/pedidos/${encodeURIComponent(ulid)}`,
  portalList: () => '/portal/pedidos',
  portalShow: (ulid: string) => `/portal/pedidos/${encodeURIComponent(ulid)}`,
  /** Envio de um arquivo ao item (route handler da mídia com `?pedido=`). */
  upload: (clientUlid: string, itemUlid: string) =>
    `/api/midia/enviar?${new URLSearchParams({ cliente: clientUlid, pedido: itemUlid }).toString()}`,
});

// ---------------------------------------------------------------------------
// Mensagens (dizem o que aconteceu e o que fazer)

export const MATERIAL_MESSAGES = Object.freeze({
  client: 'Escolha o cliente do pedido na lista e tente de novo.',
  titleRequired: 'Dê um título ao pedido (ex.: "Fotos da clínica para março").',
  titleTooLong: `O título pode ter no máximo ${MATERIAL_TITLE_MAX} caracteres. Abrevie e tente de novo.`,
  messageTooLong: `A mensagem pode ter no máximo ${MATERIAL_MESSAGE_MAX.toLocaleString('pt-BR')} caracteres. Resuma e tente de novo.`,
  dueOnInvalid: 'Informe o prazo como uma data válida (dia, mês e ano) ou deixe em branco.',
  dueOnPast: 'O prazo já passou. Escolha hoje ou uma data futura, ou deixe em branco.',
  dueOnPastOnSend:
    'O prazo deste rascunho já passou. Mude o prazo para hoje ou uma data futura e envie de novo.',
  needsFileAgency:
    'Envie pelo menos um arquivo no item antes de registrar. Use Enviar arquivos no próprio item.',
  needsTextAgency: 'Escreva a resposta que o cliente mandou antes de registrar.',
  itemsRequired: 'Inclua pelo menos um item no checklist (o que o cliente precisa mandar).',
  itemsTooMany: `Um pedido pode ter no máximo ${MATERIAL_ITEMS_MAX} itens. Divida em dois pedidos.`,
  itemLabelRequired: 'Escreva o que o cliente precisa mandar neste item, ou apague a linha.',
  itemLabelTooLong: `Cada item pode ter no máximo ${MATERIAL_LABEL_MAX} caracteres. Abrevie e use a dica para os detalhes.`,
  itemHintTooLong: `A dica pode ter no máximo ${MATERIAL_HINT_MAX} caracteres. Resuma e tente de novo.`,
  itemKind: 'Escolha o tipo de cada item: "Foto ou vídeo" ou "Texto".',
  otherClientReference: 'Escolha um item deste cliente.',
  requestNotFound:
    'Este pedido não existe mais. Atualize a página para ver os pedidos como estão agora.',
  itemNotFound:
    'Este item não existe mais neste pedido. Atualize a página para ver o pedido como está agora.',
  fileNotFound:
    'Este arquivo não existe mais (pode ter sido removido). Atualize a página para ver o item como está agora.',
  clientArchived:
    'O cliente deste pedido foi arquivado e não recebe mais pedidos. Reative o cliente antes de continuar.',
  notDraft:
    'Este pedido já foi enviado ao cliente e não pode mais ser editado. Cancele e crie outro se precisar mudar os itens.',
  alreadySent: 'Este pedido já foi enviado ao cliente. Atualize a página para ver como está agora.',
  canceled:
    'Este pedido foi cancelado pela agência e não recebe mais envios. Se ainda quer mandar o material, fale com a agência.',
  canceledAgency: 'Este pedido foi cancelado e não pode mais mudar. Crie outro pedido se precisar.',
  completed:
    'Este pedido já foi concluído pela agência e não recebe mais envios. Se precisa mandar mais, fale com a agência.',
  completedAgency:
    'Este pedido já foi concluído e não pode mais mudar. Crie outro pedido se precisar de mais material.',
  notOpen: 'Este pedido não está aberto. Atualize a página para ver como está agora.',
  itemAccepted: 'A agência já conferiu este item. Para trocar o arquivo, fale com a agência.',
  itemDismissed: 'A agência dispensou este item, então ele não precisa mais de envio.',
  itemClosedAgency:
    'Este item já foi conferido. Para mudar, use "Pedir de novo" e o cliente responde outra vez.',
  needsFile:
    'Envie pelo menos um arquivo antes de marcar como enviado. Se não tem o material, toque em Não tenho isso.',
  needsText:
    'Escreva a resposta antes de marcar como enviado. Se não tem a informação, toque em Não tenho isso.',
  textTooLong: `A resposta pode ter no máximo ${MATERIAL_RESPONSE_MAX.toLocaleString('pt-BR')} caracteres. Resuma e tente de novo.`,
  noteTooLong: `O recado pode ter no máximo ${MATERIAL_NOTE_MAX} caracteres. Resuma e tente de novo.`,
  redoNoteRequired:
    'Diga ao cliente o que mandar de novo (ex.: "a foto ficou escura, mande outra com luz do dia").',
  textItemNoUpload:
    'Este item pede uma resposta escrita, não arquivo. Escreva a resposta no campo do item.',
  reviewNotAllowed: {
    accept:
      'Só dá para aceitar um item que o cliente enviou. Atualize a página para ver o item como está agora.',
    redo: 'Este item ainda não foi respondido pelo cliente, então não há o que pedir de novo.',
    dismiss:
      'Este item já foi dispensado ou conferido. Atualize a página para ver como está agora.',
  },
  filesPerItem: `Este item já tem ${MATERIAL_UPLOAD_LIMITS.filesPerItem} arquivos, o máximo. Remova algum antes de enviar outro.`,
  requestFull:
    'Este pedido já recebeu o máximo de arquivos. Fale com a agência se precisar mandar mais.',
  rateLimited: (minutes: number) =>
    `Você enviou ${MATERIAL_UPLOAD_LIMITS.filesPerHour} arquivos na última hora, o máximo. Os que já subiram estão salvos; espere ${minutes} minuto${minutes === 1 ? '' : 's'} e envie o resto.`,
  noOrder:
    'Pelo portal, os arquivos entram por um pedido de material. Abra Pedidos e escolha o item.',
  fileInUse: 'Este arquivo já está em uso pela agência. Peça à agência para tirá-lo.',
  fileNotYours:
    'Só quem enviou o arquivo pode removê-lo. Se este arquivo não devia estar aqui, fale com a agência.',
  removeClosed:
    'Este item já foi conferido, então o arquivo não pode mais ser removido. Fale com a agência se precisar trocar.',
  saved: (title: string) =>
    `Rascunho "${title}" salvo. Confira os itens e toque em Enviar ao cliente.`,
  /** O mesmo aviso, sem o título, para o `?aviso=` do detalhe (a URL nunca leva texto). */
  savedNotice: 'Rascunho salvo. Confira os itens e toque em Enviar ao cliente.',
  sent: (title: string) =>
    `Pedido "${title}" enviado ao cliente. Ele recebe o aviso e responde pelo portal.`,
  sentNoRecipient: (title: string) =>
    `Pedido "${title}" aberto, mas ninguém do cliente pode responder pelo portal agora. Convide alguém do cliente com acesso a Pedidos ou registre o material em nome do cliente.`,
  canceledDone: (title: string) =>
    `Pedido "${title}" cancelado. O cliente não vê mais os itens pendentes.`,
  completedDone: (title: string) => `Pedido "${title}" concluído.`,
  accepted: (label: string) => `"${label}" aceito.`,
  redone: (label: string) => `Pedimos "${label}" de novo ao cliente, com o seu recado.`,
  dismissed: (label: string) => `"${label}" dispensado.`,
  autoCompleted: (label: string, title: string) =>
    `"${label}" conferido. Todos os itens obrigatórios foram conferidos, e o pedido "${title}" foi concluído.`,
  markedSent: (label: string) => `"${label}" marcado como enviado. A agência foi avisada.`,
  markedUnavailable: (label: string) => `Avisamos a agência que você não tem "${label}".`,
  onBehalf: (label: string) => `"${label}" registrado em nome do cliente.`,
  fileRemoved: (filename: string) => `"${filename}" removido.`,
  uploaded: 'Arquivo enviado.',
  duplicateHere: (filename: string) => `"${filename}" já estava neste item.`,
  duplicateLinked: (filename: string) =>
    `"${filename}" já tinha chegado à agência e agora conta para este item.`,
  duplicateElsewhere: (filename: string) =>
    `"${filename}" já foi enviado em outro item. Não foi preciso mandar de novo.`,
  connectionDropped:
    'O envio parou por falta de conexão. Os arquivos que já subiram estão salvos. Toque em Enviar fotos para mandar o resto.',
});

// ---------------------------------------------------------------------------
// Formas das telas (o servidor monta; os componentes só mostram)

export interface MaterialFileView {
  ulid: string;
  filename: string;
  isVideo: boolean;
  thumbUrl: string;
  downloadUrl: string;
  /** "Enviado por Ana em 08/01/2027 14:30" (ou só a data). */
  uploadedLabel: string;
  canRemove: boolean;
}

export interface MaterialItemView {
  ulid: string;
  label: string;
  hint: string | null;
  kind: MaterialItemKind;
  kindLabel: string;
  required: boolean;
  status: MaterialItemStatus;
  statusLabel: string;
  statusClasses: string;
  responseText: string | null;
  clientNote: string | null;
  agencyNote: string | null;
  /** "Marcado por Ana em 08/01/2027 14:30" (ou nulo). */
  markedLabel: string | null;
  files: MaterialFileView[];
  /** Quantos arquivos ainda cabem no item. */
  filesLeft: number;
  /** Endereço do envio (`?pedido=`), quando a pessoa pode enviar arquivo ao item agora. */
  uploadUrl: string | null;
  canMark: boolean;
  review: { accept: boolean; redo: boolean; dismiss: boolean };
  canRegisterOnBehalf: boolean;
}

export interface MaterialListRow {
  ulid: string;
  title: string;
  clientName: string;
  display: MaterialRequestDisplay;
  displayLabel: string;
  displayClasses: string;
  /** "3 de 5 respondidos · 2 para conferir". */
  progressLabel: string;
  dueLabel: string | null;
  overdue: boolean;
  href: string;
}

export interface PortalMaterialListRow {
  ulid: string;
  title: string;
  clientName: string;
  open: boolean;
  statusLabel: string;
  statusClasses: string;
  progressLabel: string;
  href: string;
}
