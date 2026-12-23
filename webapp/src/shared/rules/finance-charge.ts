import { FinanceEntryStatus } from '../enums/finance-entry-status';
import { addCalendarDays } from './agency-time';
import {
  FINANCE_MESSAGES,
  FINANCE_REMINDER_CATCH_UP_DAYS,
  formatCalendarDate,
  normalizeReminderOffsets,
} from './finance';
import { whatsAppUrl } from './whatsapp';

/**
 * Regras puras da cobrança (ESPEC-FASES-2-4, H.2.5, H.7, H.8 e H.9; passo F4-6), ao lado das de
 * `finance.ts` (link, régua e WhatsApp do F4-1): o estado da página `/pagar/<token>`, a janela dos
 * candidatos da régua, a mensagem do "Falar no WhatsApp" de quem paga e os textos da folha Cobrar
 * que o F4-1 não trouxe. Código puro (servidor e navegador).
 */

// ---------------------------------------------------------------------------
// Estado da página do link (H.2.5)

export type ChargeLinkState = 'unavailable' | 'canceled' | 'paid' | 'open';

/**
 * O que a página mostra, nesta ordem (A.4): cliente arquivado → revogado → vencido (o link não vale
 * mais: "peça um link novo") → cancelado → pago ("Pago em …") → em aberto (Pix e boleto). O token
 * inexistente (ou de cliente excluído, que leva os links em cascata) é 404, antes disto.
 */
export function chargeLinkState(input: {
  clientArchived: boolean;
  revoked: boolean;
  expired: boolean;
  status: FinanceEntryStatus;
}): ChargeLinkState {
  if (input.clientArchived || input.revoked || input.expired) {
    return 'unavailable';
  }
  if (input.status === FinanceEntryStatus.Canceled) {
    return 'canceled';
  }
  return input.status === FinanceEntryStatus.Paid ? 'paid' : 'open';
}

/** O texto de cada estado que não é "em aberto" (o de "pago" leva a data). */
export function chargeLinkStateMessage(
  state: ChargeLinkState,
  paidOn: string | null,
): string | null {
  switch (state) {
    case 'unavailable':
      return FINANCE_MESSAGES.linkUnavailable;
    case 'canceled':
      return FINANCE_MESSAGES.linkCanceled;
    case 'paid':
      return paidOn === null
        ? CHARGE_MESSAGES.paidWithoutDate
        : FINANCE_MESSAGES.linkPaid(formatCalendarDate(paidOn));
    case 'open':
      return null;
  }
}

// ---------------------------------------------------------------------------
// Régua (H.8): quais vencimentos ainda podem ter um estágio devido hoje

/** O agendador (BullMQ): `10 12 * * *` UTC = 09:10 em Recife (UTC−3, sem horário de verão). */
export const FINANCE_REMINDERS_SCHEDULER_ID = 'lembrar-cobrancas';
export const FINANCE_REMINDERS_PATTERN = '10 12 * * *';

/** Quantos títulos a régua olha por execução (o resto fica para a do dia seguinte). */
export const FINANCE_REMINDERS_BATCH = 1_000;

/**
 * A janela de vencimentos que a régua olha hoje: do vencimento que ainda cabe no estágio mais
 * tardio (o maior dia depois do vencimento + os 2 dias de atraso aceito) ao vencimento do estágio
 * mais adiantado (3 dias antes → vencimentos até hoje + 3). Sem dias ligados, `null`.
 */
export function reminderDueWindow(
  today: string,
  offsets: readonly number[],
): { from: string; to: string } | null {
  const enabled = normalizeReminderOffsets(offsets);
  if (enabled.length === 0) {
    return null;
  }
  const latest = Math.max(...enabled);
  const earliest = Math.min(...enabled);
  return {
    from: addCalendarDays(today, -(latest + Math.ceil(FINANCE_REMINDER_CATCH_UP_DAYS))),
    to: addCalendarDays(today, -earliest),
  };
}

// ---------------------------------------------------------------------------
// WhatsApp de quem paga (H.2.5, **Falar no WhatsApp**)

/** "Olá! Estou falando sobre a cobrança 2026/0123." (nada de valor, Pix ou link). */
export function payerWhatsAppText(code: string): string {
  return `Olá! Estou falando sobre a cobrança ${code}.`;
}

/** `https://wa.me/<telefone da agência>?text=…` (sem telefone, o WhatsApp pede o contato). */
export function payerWhatsAppUrl(agencyPhone: string | null, code: string): string {
  return whatsAppUrl(agencyPhone, payerWhatsAppText(code));
}

// ---------------------------------------------------------------------------
// Textos (o que aconteceu e o que fazer)

export const CHARGE_MESSAGES = Object.freeze({
  paidWithoutDate: 'Esta cobrança já está paga. Obrigado!',
  notOpen:
    'Este título não está mais em aberto (já foi pago ou cancelado). Atualize a página para ver a situação atual.',
  noEmail:
    'Este cliente não tem e-mail de cobrança. Cadastre em "Editar contato de cobrança" e tente de novo.',
  mailNotQueued:
    'Não conseguimos colocar a cobrança na fila de envio agora. Nada foi enviado. Tente de novo em alguns minutos ou copie o link e mande pelo WhatsApp.',
  noPixKey:
    'A chave Pix das cobranças ainda não foi cadastrada. Peça a um proprietário para configurar em Financeiro → Configurações.',
  linkCopied: 'Link copiado. Mande para o cliente pelo canal que preferir.',
  pixCopiedForWhatsApp:
    'Código Pix copiado. Cole numa mensagem separada, depois da mensagem com o link.',
  noteRecorded: 'Contato registrado no histórico de cobrança.',
  remindersPaused: (until: string | null) =>
    until === null
      ? 'Lembretes pausados até você retomar. As cobranças manuais continuam funcionando.'
      : `Lembretes pausados até ${formatCalendarDate(until)}. Eles voltam sozinhos no dia seguinte.`,
  remindersResumed: 'Lembretes retomados. O próximo sai no dia certo da régua.',
  pauseInPast: 'Escolha uma data a partir de hoje para pausar os lembretes.',
  linksRevoked: (count: number) =>
    count === 0
      ? 'Nenhum link de cobrança estava valendo.'
      : count === 1
        ? '1 link de cobrança foi desativado. Quem tentar abrir vai ver que ele não vale mais.'
        : `${count} links de cobrança foram desativados. Quem tentar abrir vai ver que eles não valem mais.`,
  clientArchived:
    'Este cliente está arquivado: o link de cobrança não abriria para ele. Reative o cliente para cobrar por link ou e-mail.',
  payerAlreadyPaid: 'Este pagamento já foi confirmado. Obrigado!',
  payerNoticeTooSoon:
    'Você já avisou que pagou há pouco. A confirmação sai em até 1 dia útil; se precisar, fale pelo WhatsApp.',
});

/** "pausado até" de um pedido de pausa: data no passado não vale (hoje vale). */
export function pauseUntilProblem(until: string | null, today: string): string | null {
  return until !== null && until < today ? CHARGE_MESSAGES.pauseInPast : null;
}
