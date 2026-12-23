import {
  FINANCE_DAILY_LOCAL_TIME,
  FINANCE_DAILY_STATUS,
  FINANCE_HEARTBEAT_STALE_HOURS,
  isFinanceRoutineStale,
} from './finance-daily';

/**
 * A linha "Rotina do financeiro" da Saúde do sistema (ESPEC-FASES-2-4, A.17 e H.8; passo F4-9),
 * a partir do batimento `financeiro` em `system_heartbeats` que o `runFinanceDaily` grava. Código
 * puro: a consulta lê o batimento e a tela só mostra.
 *
 * - `ok`: rodou nas últimas 26 h ("Última execução: …", com o resumo das contagens).
 * - `stale`: o último batimento tem mais de 26 h — atenção (os fees do mês e os lembretes podem
 *   não ter saído).
 * - `never`: o servidor ainda não rodou a rotina (instalação nova, ou antes das 06:17 do primeiro
 *   dia). Sem alarme: só diz quando ela roda.
 *
 * E "Conferência do financeiro" quando a última `checkFinanceIntegrity` da rotina achou divergência
 * (`last_status = 'divergencia'`): "Inconsistência no financeiro: …".
 */

export type FinanceRoutineState = 'ok' | 'stale' | 'never';

export function financeRoutineState(lastRunAt: Date | null, now: Date): FinanceRoutineState {
  if (lastRunAt === null) {
    return 'never';
  }
  return isFinanceRoutineStale(lastRunAt, now) ? 'stale' : 'ok';
}

const DIVERGENCES = /achou (\d+) divergências?/;

/**
 * Quantas divergências a última conferência achou, pelo batimento: `null` quando ela não achou
 * nenhuma (situação diferente de `divergencia`). O número vem do resumo da rotina
 * (`financeDailySummary`: "a conferência achou 2 divergências"); sem ele, 0 (a situação já diz que
 * houve divergência; a tela não inventa a quantidade).
 */
export function financeDivergenceCount(
  lastStatus: string | null,
  lastMessage: string | null,
): number | null {
  if (lastStatus !== FINANCE_DAILY_STATUS.Divergence) {
    return null;
  }
  const match = DIVERGENCES.exec(lastMessage ?? '');
  return match ? Number(match[1]) : 0;
}

function divergences(count: number): string {
  if (count === 0) {
    return 'a última conferência achou divergência';
  }
  return `a última conferência achou ${count} ${count === 1 ? 'divergência' : 'divergências'}`;
}

export const FINANCE_HEALTH_TEXT = Object.freeze({
  title: 'Rotina do financeiro',
  lastRun: (when: string) => `Última execução: ${when}`,
  neverRun: 'ainda não rodou neste servidor',
  neverRunHint: `O worker roda a rotina do financeiro todo dia às ${FINANCE_DAILY_LOCAL_TIME} (horário de Recife): gera as parcelas dos fees, avisa reajustes e confere os recebimentos.`,
  /**
   * H.8, com a última frase adaptada: o aviso aparece na própria Saúde do sistema (o batimento do
   * worker e os jobs falhados estão nesta seção).
   */
  stale: (when: string, cli: string) =>
    `A rotina do financeiro não roda desde ${when}. Os fees do mês e os lembretes podem não ter saído. Confira o batimento do worker e os jobs falhados nesta seção ("docker compose logs worker" mostra o que ele registrou); para rodar a rotina agora, use ${cli} finance:daily.`,
  staleHint: `Mais de ${FINANCE_HEARTBEAT_STALE_HOURS} h sem rodar.`,
  checkTitle: 'Conferência do financeiro',
  /** `cli` é o começo do comando da CLI no servidor (`docker compose run … cli.js`). */
  divergence: (count: number, cli: string) =>
    `Inconsistência no financeiro: ${divergences(count)} entre recebimentos, situações e numeração dos títulos. Nada foi corrigido sozinho. Veja quais com ${cli} finance:check e confira cada título no painel antes de mexer; se for a numeração, fale com quem cuida do servidor.`,
  unavailable:
    'Não foi possível ler a rotina do financeiro agora (o banco não respondeu a tempo). Recarregue a página em instantes.',
});
