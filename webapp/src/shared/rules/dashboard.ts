import { captionExcerpt } from './approvals';
import { formatDateTimeIn, formatIn } from './datetime';
import { limitText } from './text';

/**
 * Regras puras e textos do painel inicial da agência (`/painel`,
 * `Agency\DashboardController` e `agency/dashboard.blade.php` do Laravel,
 * TELAS-112 a TELAS-117, CLIENTES-082 a CLIENTES-088 e CLIENTES-159 a
 * CLIENTES-164). Código puro: servidor e testes usam as mesmas funções.
 *
 * Diferenças intencionais (docs/ARQUITETURA.md, seção 23): os indicadores
 * contam tudo, não a lista cortada em 8 (TELAS-222, CLIENTES-181); a linha de
 * "Travado com o cliente" diz o prazo de decisão do pedido da versão atual
 * (CLIENTES-292); "Minhas tarefas" põe as sem prazo por último e diz
 * "atrasada" em texto, não só pela cor (TELAS-397); o mês de "Volume
 * publicado no mês" é o do fuso de cada cliente (TELAS-224).
 */

/** Itens por lista (`limit(8)` do controller, TELAS-413). */
export const DASHBOARD_LIST_LIMIT = 8;
/** "Vence em 24h": prazo de decisão entre agora e agora + 24 h (`Approval::dueWithin(24)`). */
export const DASHBOARD_DUE_SOON_HOURS = 24;
/** "Tokens expirando": validade até agora + 7 dias, inclusive vencidos (`expiringWithin(7)`). */
export const DASHBOARD_TOKEN_DAYS = 7;

export const DASHBOARD_MESSAGES = Object.freeze({
  title: 'Painel',
  subtitle: 'O que exige ação agora',
  statAwaiting: 'Aguardando cliente',
  statAwaitingHint: 'posts parados na aprovação',
  statDueSoon: 'Vence em 24h',
  statDueSoonHint: 'prazos de aprovação',
  statFailed: 'Publicações com falha',
  statFailedHint: 'exigem diagnóstico',
  statTokens: 'Tokens expirando',
  statTokensHint: 'nos próximos 7 dias',
  stuckTitle: 'Travado com o cliente',
  stuckEmpty: 'Nada travado com o cliente',
  stuckEmptyHint:
    'Quando um post for enviado para aprovação ele aparece aqui, com o prazo de decisão.',
  failedTitle: 'Publicações com falha',
  failedEmpty: 'Nenhuma falha de publicação',
  failedEmptyHint: 'Quando o motor de publicação falhar, o erro e a próxima ação aparecem aqui.',
  failedNoError: 'Erro não registrado',
  tokensTitle: 'Contas que vão parar de publicar',
  tokensEmpty: 'Todos os tokens em dia',
  tokensEmptyHint: 'A renovação automática roda diariamente às 03:00 UTC e avisa aqui se falhar.',
  tasksTitle: 'Minhas tarefas',
  tasksEmpty: 'Sem tarefas abertas para você',
  tasksEmptyHint: 'Tarefas atribuídas a você aparecem aqui, ordenadas pelo prazo.',
  noDeadline: 'sem prazo',
  upcomingTitle: 'Próximas publicações',
  upcomingEmpty: 'Nada agendado por enquanto',
  upcomingEmptyHint:
    'Quando um post for aprovado com data de publicação, ele aparece aqui na ordem em que vai sair.',
  volumeTitle: 'Volume publicado no mês',
  // Modo organizador (Fase 1, ARQUITETURA §34): no lugar de falhas e tokens do Instagram.
  statToday: 'Para publicar hoje',
  statTodayHint: 'aprovados para hoje',
  statOverdue: 'Atrasados',
  statOverdueHint: 'passaram da hora sem ser marcados',
  todayTitle: 'Para publicar hoje',
  todayEmpty: 'Nada para publicar hoje',
  todayEmptyHint:
    'Os posts aprovados ou agendados para hoje aparecem aqui, na ordem em que vão ao ar. Depois de postar no Instagram, abra o post e use "Marcar como publicado".',
  overdueTitle: 'Atrasados',
  overdueEmpty: 'Nenhum post atrasado',
  overdueEmptyHint:
    'Quando a hora de um post aprovado passar sem ele ser marcado como publicado, ele aparece aqui. Abra o post e marque como publicado, ou reagende pelo calendário.',
  /** Linha de "Atrasados": o que fazer. */
  overdueLine: 'passou da hora: marque como publicado ou reagende',
  /** Linha cujo mês no fuso do cliente não é o do subtítulo (virada do mês). */
  volumeClientMonth: (month: string) => `${month}, no fuso do cliente`,
  shortcutsLabel: 'Atalhos',
  noClientsAgency: 'Nenhum cliente cadastrado',
  noClientsAgencyHint:
    'Cadastre o primeiro cliente em Clientes. Os posts, as tarefas e as publicações dele aparecem neste painel.',
  noClientsMember: 'Nenhum cliente atribuído a você',
  noClientsMemberHint:
    'Peça a um administrador para vincular você a um cliente. O vínculo é o que define tudo o que você enxerga no sistema.',
  /** Post aguardando o cliente sem pedido da versão atual (editado depois de aprovado, APROVACAO-285). */
  stuckNoRequest: 'sem pedido aberto: reenvie o link pela fila de aprovação',
  /** O mesmo para quem não envia para aprovação (o criador, sem `approvals.request`, B-18). */
  stuckNoRequestNoSend: 'sem pedido aberto: avise um gestor para reenviar o link',
});

/** Legenda das listas do painel: até 60 caracteres, ou "Sem legenda" (`Str::limit`, TELAS-377). */
export function dashboardCaption(caption: string | null): string {
  return captionExcerpt(caption, 60, 'Sem legenda');
}

/** Último erro da publicação: até 90 caracteres, ou "Erro não registrado" (TELAS-114). */
export function dashboardErrorExcerpt(lastError: string | null): string {
  const text = lastError ?? '';
  return limitText(text.trim() === '' ? DASHBOARD_MESSAGES.failedNoError : text, 90);
}

/**
 * "{cliente} · {@conta ou 'sem conta'} · {data e hora ou 'sem data'}" de
 * "Travado com o cliente" (TELAS-113). Sem data, "sem data", como a fila da
 * agência (no Laravel, "—" no meio da frase, TELAS-382).
 */
export function stuckMetaLine(
  clientName: string,
  accountLabel: string | null,
  scheduledLabel: string | null,
): string {
  return `${clientName} · ${accountLabel ?? 'sem conta'} · ${scheduledLabel ?? 'sem data'}`;
}

/**
 * Prazo de decisão na linha de "Travado com o cliente" (CLIENTES-292: o
 * estado vazio promete "com o prazo de decisão", e no Laravel a linha só
 * mostrava a data de publicação). Só o pedido pendente da versão atual conta
 * (APROVACAO-192); sem ele, o post voltou ao cliente sem pedido aberto e
 * precisa de reenvio (APROVACAO-285).
 */
export function stuckDeadlineLine(
  pending: { dueAt: Date | null } | null,
  timeZone: string,
  now: Date,
  canRequest = true,
): { text: string; overdue: boolean } {
  if (pending === null) {
    // Quem não envia para aprovação não é mandado reenviar (B-18).
    return {
      text: canRequest
        ? DASHBOARD_MESSAGES.stuckNoRequest
        : DASHBOARD_MESSAGES.stuckNoRequestNoSend,
      overdue: false,
    };
  }
  if (pending.dueAt === null) {
    return { text: 'sem prazo de decisão', overdue: false };
  }
  const label = formatDateTimeIn(pending.dueAt, timeZone);
  return pending.dueAt.getTime() < now.getTime()
    ? { text: `prazo vencido em ${label}`, overdue: true }
    : { text: `responder até ${label}`, overdue: false };
}

/** "expira {dd/mm/aaaa}" no fuso do cliente, também para token já vencido (CLIENTES-162). */
export function tokenExpiryLabel(expiresAt: Date, timeZone: string): string {
  return `expira ${formatIn(expiresAt, 'dd/MM/yyyy', timeZone)}`;
}

/**
 * Prazo em "Minhas tarefas": `dd/mm/aaaa` no fuso do cliente, "sem prazo"
 * sem data; atrasada com "atrasada · " na frente, como o quadro de tarefas
 * (no Laravel só a cor vermelha dizia isso: WCAG 1.4.1).
 */
export function myTaskDueLabel(dueAt: Date | null, timeZone: string, overdue: boolean): string {
  if (dueAt === null) {
    return DASHBOARD_MESSAGES.noDeadline;
  }
  const date = formatIn(dueAt, 'dd/MM/yyyy', timeZone);
  return overdue ? `atrasada · ${date}` : date;
}

/** Tom dos indicadores de falha e de token: verde com zero, vermelho com algum (TELAS-112). */
export function problemTone(count: number): 'good' | 'alert' {
  return count === 0 ? 'good' : 'alert';
}

/**
 * Janela da consulta de "Para publicar hoje": de agora até agora + 26 h cobre o fim do dia em
 * qualquer fuso (o fim do dia local está a no máximo 24 h, mais a folga de um dia de 25 h no fim
 * do horário de verão); cada post é conferido no fuso do seu cliente (`isLaterToday`).
 */
export const DASHBOARD_TODAY_WINDOW_HOURS = 26;

/**
 * O post sai no resto de hoje, no fuso do cliente: a hora ainda não passou (`now` ou depois) e o
 * dia civil é o de `now` nesse fuso. A hora que já passou é "Atrasado" (decisão da Fase 1,
 * ARQUITETURA §34: os dois blocos não repetem post).
 */
export function isLaterToday(scheduledAt: Date, now: Date, timeZone: string): boolean {
  return (
    scheduledAt.getTime() >= now.getTime() &&
    formatIn(scheduledAt, 'yyyy-MM-dd', timeZone) === formatIn(now, 'yyyy-MM-dd', timeZone)
  );
}

/** "Atrasado": a hora marcada já passou (antes de `now`). Sem data, nunca. */
export function isOverdue(scheduledAt: Date | null, now: Date): boolean {
  return scheduledAt !== null && scheduledAt.getTime() < now.getTime();
}

/** Tom dos indicadores do organizador: "Atrasados" vermelho com algum; "Para hoje" neutro. */
export function overdueTone(count: number): 'good' | 'alert' {
  return problemTone(count);
}
