import type { ReminderStage } from '../reminders';

/**
 * Rotinas do comercial (ESPEC-FASES-2-4, A.11, A.17 e G.7; passo C8): os agendadores
 * `expirar-orcamentos` e `lembrar-comercial`, os estágios dos lembretes, a limpeza dos desafios de
 * código no `limpar-logs` e os textos da linha "Documentos comerciais" da Saúde do sistema. Código
 * puro (servidor e navegador).
 *
 * O resultado guardado no job leva **só contagens** (as duas rotinas entram em `withoutClientText`,
 * A.11): número, título, cliente e e-mail ficam no log e nos avisos.
 */

/** Vence os orçamentos enviados cuja validade passou (de hora em hora, no minuto 7). */
export const EXPIRE_QUOTES_SCHEDULER_ID = 'expirar-orcamentos';
export const EXPIRE_QUOTES_PATTERN = '7 * * * *';

/** Lembretes do orçamento e do contrato: 12:20 UTC = 09:20 em Recife (UTC−3). */
export const REMIND_COMMERCIAL_SCHEDULER_ID = 'lembrar-comercial';
export const REMIND_COMMERCIAL_PATTERN = '20 12 * * *';

/** As linhas das duas rotinas em `system_heartbeats` (última execução, na Saúde). */
export const EXPIRE_QUOTES_HEARTBEAT_NAME = 'expirar-orcamentos';
export const REMIND_COMMERCIAL_HEARTBEAT_NAME = 'lembrar-comercial';

/** Orçamentos e contratos por categoria a cada passada (o resto fica para a próxima). */
export const COMMERCIAL_ROUTINE_BATCH = 200;

/**
 * Lembretes do orçamento, contados da validade da versão viva (`expires_at`, o fim do dia em
 * Recife): 1 = três dias antes, 2 = no último dia; os dois às 09:00 de Recife. Quem já está no
 * último dia não recebe mais o "faltam 3 dias".
 */
export const QUOTE_REMINDER_STAGES: readonly ReminderStage[] = Object.freeze([
  { offsetDays: -3, notBeforeLocal: '09:00' },
  { offsetDays: 0, notBeforeLocal: '09:00' },
]);

/**
 * Lembretes do contrato ao contratante, contados de quando chegou a vez dele (a última assinatura
 * antes da dele, ou o envio): 1 = três dias depois, 2 = sete dias depois; às 09:00 de Recife.
 */
export const CONTRACT_REMINDER_STAGES: readonly ReminderStage[] = Object.freeze([
  { offsetDays: 3, notBeforeLocal: '09:00' },
  { offsetDays: 7, notBeforeLocal: '09:00' },
]);

/**
 * Atraso máximo aceito para um estágio (um dia): a rotina roda uma vez por dia; com o worker
 * parado mais que isso, o estágio velho não sai (nem dois de uma vez).
 */
export const COMMERCIAL_REMINDER_CATCH_UP_DAYS = 1;

/** O estágio do lembrete do orçamento no e-mail `quote-expiring`. */
export type QuoteExpiringStage = 'three_days' | 'last_day';

export function quoteExpiringStage(stage: number): QuoteExpiringStage {
  return stage >= 2 ? 'last_day' : 'three_days';
}

/** Desafios de código (`commercial_otp_challenges`) com mais disto saem no `limpar-logs`. */
export const COMMERCIAL_OTP_RETENTION_DAYS = 30;

/** PDF `pending` há mais disto está "preso" na Saúde (o job pode ter se perdido). */
export const COMMERCIAL_PDF_STUCK_MINUTES = 10;

/** Quantos PDFs "Gerar PDF de novo" devolve à fila por clique (o resto no clique seguinte). */
export const COMMERCIAL_PDF_RETRY_LIMIT = 50;

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** Textos da linha "Documentos comerciais" da Saúde do sistema (A.17). */
export const COMMERCIAL_HEALTH_TEXT = Object.freeze({
  title: 'Documentos comerciais',
  unavailable:
    'Não foi possível ler os documentos comerciais agora (o banco não respondeu a tempo). Recarregue a página em instantes.',
  failedLabel: (count: number) => `PDFs com falha: ${count}`,
  stuckLabel: (count: number) =>
    `PDFs esperando há mais de ${COMMERCIAL_PDF_STUCK_MINUTES} min: ${count}`,
  advice:
    'Toque em "Gerar PDF de novo" para devolver esses PDFs à fila. Se voltarem a falhar, confira o worker no servidor ("docker compose logs worker") e avise o suporte.',
  retry: 'Gerar PDF de novo',
  retryPending: 'Devolvendo à fila…',
  expireLabel: 'Vencimento dos orçamentos',
  remindLabel: 'Lembretes do comercial',
  lastRun: (when: string) => `última execução ${when}`,
  neverRun: 'ainda não rodou neste servidor',
  neverRunHint: 'O worker roda o vencimento de hora em hora e os lembretes às 09:20.',
  retried: (count: number) =>
    count === 0
      ? 'Nenhum PDF com falha ou esperando para devolver à fila.'
      : `${count} ${plural(count, 'PDF voltou', 'PDFs voltaram')} para a fila. Atualize a página em alguns minutos para conferir.`,
  retryQueueDown:
    'Os PDFs foram marcados para gerar de novo, mas a fila não respondeu. Tente de novo em instantes; se repetir, confira o Redis no servidor.',
} as const);
