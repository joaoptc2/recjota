import { agencyToday } from './agency-time';
import { formatBrl } from './money';

/**
 * Rotina diária do financeiro (ESPEC-FASES-2-4, A.11, A.17 e H.8; passo F4-5): o agendador
 * `financeiro-diario`, o batimento `financeiro` em `system_heartbeats`, a conferência
 * (`checkFinanceIntegrity`) e os textos do resumo. Código puro (servidor e navegador): a rotina, a
 * CLI e a linha "Rotina do financeiro" da Saúde do sistema (passo F4-9) leem daqui.
 *
 * O resumo guardado (resultado do job e `last_message` do batimento) leva **só contagens**: nunca
 * nome de cliente, descrição, valor ou e-mail (a rotina entra em `withoutClientText`, A.11).
 */

/** O agendador (BullMQ) e o horário: 09:17 UTC = 06:17 em Recife (UTC−3, sem horário de verão). */
export const FINANCE_DAILY_SCHEDULER_ID = 'financeiro-diario';
export const FINANCE_DAILY_PATTERN = '17 9 * * *';
export const FINANCE_DAILY_LOCAL_TIME = '06:17';

/** Trava "uma passada por vez" (advisory lock de sessão): a rotina do worker e a da CLI. */
export const FINANCE_DAILY_LOCK_KEY = 'finance-daily';

/** A linha da rotina em `system_heartbeats` (ao lado da `scheduler` do worker). */
export const FINANCE_HEARTBEAT_NAME = 'financeiro';

/** Batimento do financeiro com mais disto é "atenção" na Saúde (H.8: rotina diária + folga). */
export const FINANCE_HEARTBEAT_STALE_HOURS = 26;

/** Quantos fees a rotina olha por execução (o resto fica para a do dia seguinte). */
export const FINANCE_DAILY_BATCH = 1_000;

/** Situação gravada em `system_heartbeats.last_status` da linha `financeiro`. */
export const FINANCE_DAILY_STATUS = Object.freeze({
  /** Tudo certo. */
  Ok: 'ok',
  /** A conferência achou divergência (Saúde: "Inconsistência no financeiro: …"). */
  Divergence: 'divergencia',
  /** Algum fee ou aviso ficou para a próxima execução (erro só desse item; o log diz qual). */
  Partial: 'parcial',
} as const);
export type FinanceDailyStatus = (typeof FINANCE_DAILY_STATUS)[keyof typeof FINANCE_DAILY_STATUS];

/** O "hoje" da rotina: o dia de Recife no instante da execução (A.8, `agencyToday`). */
export function financeDailyToday(now: Date): string {
  return agencyToday(now);
}

/**
 * O batimento da rotina do financeiro está velho? Sem batimento (nunca rodou) ou com o último há
 * mais de 26 h. Exatamente no limite ainda não está.
 */
export function isFinanceRoutineStale(lastRunAt: Date | null, now: Date): boolean {
  return (
    lastRunAt === null ||
    lastRunAt.getTime() < now.getTime() - FINANCE_HEARTBEAT_STALE_HOURS * 3_600_000
  );
}

// ---------------------------------------------------------------------------
// Conferência (`checkFinanceIntegrity`)

/** O que a conferência confere (H.8, passo 5). */
export const FINANCE_CHECK_KINDS = Object.freeze([
  /** Σ do principal dos recebimentos não estornados ≠ `paid_cents` do título. */
  'paid_sum',
  /** `paid_on` do título ≠ a data do último recebimento não estornado. */
  'paid_on',
  /** Situação incoerente com os valores (pago sem quitar, em aberto quitado, cancelado sem motivo). */
  'status',
  /** O maior código do ano passa do contador (`document_sequences`): o próximo repetiria. */
  'sequence_behind',
  /** Há código no ano e não há contador do ano. */
  'sequence_missing',
] as const);
export type FinanceCheckKind = (typeof FINANCE_CHECK_KINDS)[number];

export const FINANCE_CHECK_LABELS: Readonly<Record<FinanceCheckKind, string>> = Object.freeze({
  paid_sum:
    'a soma dos recebimentos não estornados não bate com o valor recebido gravado no título',
  paid_on: 'a data de pagamento do título não é a do último recebimento não estornado',
  status: 'a situação do título não combina com o valor recebido',
  sequence_behind:
    'o maior código de cobrança do ano passa do contador da numeração (o próximo código repetiria um que já existe)',
  sequence_missing: 'há códigos de cobrança no ano, mas o contador da numeração do ano não existe',
});

export interface FinanceCheckIssue {
  kind: FinanceCheckKind;
  /** Título (`paid_sum`, `paid_on`, `status`). */
  entryUlid?: string;
  /** Código do título ("2026/0123"), quando tem. */
  code?: string | null;
  /** Ano da numeração (`sequence_*`). */
  year?: number;
  /** O que o banco tem e o que deveria ter (centavos, data, situação ou número). */
  expected?: string | number | null;
  actual?: string | number | null;
}

/** Contagem por tipo (para o log e o resumo, sem ULID nem valor). */
export function countIssuesByKind(
  issues: readonly FinanceCheckIssue[],
): Partial<Record<FinanceCheckKind, number>> {
  const counts: Partial<Record<FinanceCheckKind, number>> = {};
  for (const issue of issues) {
    counts[issue.kind] = (counts[issue.kind] ?? 0) + 1;
  }
  return counts;
}

/** Uma linha da divergência para o terminal (`finance:check`): o título ou o ano e o que houve. */
export function financeCheckLine(issue: FinanceCheckIssue): string {
  const where =
    issue.entryUlid !== undefined
      ? `Título ${issue.code ?? 'a pagar'} (${issue.entryUlid})`
      : `Numeração de ${issue.year ?? '?'}`;
  const show = (value: string | number | null | undefined) =>
    value === null || value === undefined
      ? 'nada'
      : issue.kind === 'paid_sum' && typeof value === 'number'
        ? formatBrl(value)
        : String(value);
  const detail =
    issue.expected === undefined && issue.actual === undefined
      ? ''
      : issue.expected === undefined
        ? ` (gravado: ${show(issue.actual)})`
        : ` (esperado: ${show(issue.expected)}; gravado: ${show(issue.actual)})`;
  return `${where}: ${FINANCE_CHECK_LABELS[issue.kind]}${detail}.`;
}

// ---------------------------------------------------------------------------
// Resumo

export interface FinanceDailyCounts {
  /** Parcelas de fee criadas. */
  generated: number;
  /** Fees que geraram parcela. */
  recurrences: number;
  /** Fees que estavam travados por outra operação (ficam para a próxima). */
  locked: number;
  /** Fees ou avisos que falharam (ficam para a próxima; o log diz qual). */
  failed: number;
  adjustmentAlerts: number;
  endAlerts: number;
  /** Divergências da conferência. */
  issues: number;
  /** Orçamentos liberados que a rede de segurança do F4-8 transformou em cobrança agora. */
  materialized: number;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** A situação do batimento a partir das contagens. */
export function financeDailyStatus(counts: FinanceDailyCounts): FinanceDailyStatus {
  if (counts.issues > 0) {
    return FINANCE_DAILY_STATUS.Divergence;
  }
  return counts.failed > 0 ? FINANCE_DAILY_STATUS.Partial : FINANCE_DAILY_STATUS.Ok;
}

/**
 * O resumo da execução (o `last_message` do batimento e a saída do `finance:daily`): só contagens.
 * "2 parcelas de fee geradas (2 fees); 1 aviso de reajuste e nenhum de fim; conferência sem
 * divergência."
 */
export function financeDailySummary(counts: FinanceDailyCounts): string {
  const generated =
    counts.generated === 0
      ? 'Nenhuma parcela de fee nova'
      : `${plural(counts.generated, 'parcela de fee gerada', 'parcelas de fee geradas')} (${plural(counts.recurrences, 'fee', 'fees')})`;
  const alerts = `${plural(counts.adjustmentAlerts, 'aviso de reajuste', 'avisos de reajuste')} e ${
    counts.endAlerts === 0 ? 'nenhum de fim' : plural(counts.endAlerts, 'de fim', 'de fim')
  }`;
  const check =
    counts.issues === 0
      ? 'conferência sem divergência'
      : `a conferência achou ${plural(counts.issues, 'divergência', 'divergências')}: rode cli finance:check para ver quais`;
  const pending =
    counts.locked + counts.failed === 0
      ? ''
      : ` ${plural(counts.locked + counts.failed, 'fee ou aviso ficou', 'fees ou avisos ficaram')} para a próxima execução (veja o log do worker).`;
  const materialized =
    counts.materialized === 0
      ? ''
      : ` ${plural(counts.materialized, 'orçamento liberado virou cobrança', 'orçamentos liberados viraram cobrança')} pela rede de segurança.`;
  return `${generated}; ${alerts}; ${check}.${materialized}${pending}`;
}

export const FINANCE_DAILY_TEXT = Object.freeze({
  busy: 'A rotina do financeiro já está rodando agora (pelo worker ou por outra CLI). Espere alguns minutos e confira em Configurações → Saúde do sistema.',
  checkOk: 'Conferência do financeiro sem divergência: recebimentos, situações e numeração batem.',
  checkFooter: (count: number) =>
    `${plural(count, 'divergência encontrada', 'divergências encontradas')}. Nada foi corrigido: confira cada título no painel (Financeiro → A receber ou A pagar) antes de mexer; se o problema for a numeração, fale com quem cuida do servidor.`,
});
