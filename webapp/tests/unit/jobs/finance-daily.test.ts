import { describe, expect, it } from 'vitest';
import {
  JobName,
  jobDefinitions,
  jobIdFor,
  parseJobPayload,
  QueueName,
} from '@/server/jobs/queues';
import { activeSchedulers, schedulers } from '@/server/jobs/schedulers';
import { localDateIn } from '@/shared/rules/agency-time';
import {
  countIssuesByKind,
  FINANCE_DAILY_LOCAL_TIME,
  FINANCE_DAILY_PATTERN,
  FINANCE_DAILY_SCHEDULER_ID,
  FINANCE_DAILY_STATUS,
  FINANCE_HEARTBEAT_NAME,
  FINANCE_HEARTBEAT_STALE_HOURS,
  type FinanceDailyCounts,
  financeCheckLine,
  financeDailyStatus,
  financeDailySummary,
  financeDailyToday,
  isFinanceRoutineStale,
} from '@/shared/rules/finance-daily';
import { recurrencePlan } from '@/shared/rules/finance-recurrence';
import { isInstagramRoutine } from '@/shared/rules/instagram-mode';

/**
 * Rotina diária do financeiro (ESPEC-FASES-2-4, A.11 e H.8; passo F4-5): o agendador, o job, o fuso
 * de Recife, a idempotência do plano (duas rotinas seguidas ou em paralelo não geram o mesmo mês) e
 * o resumo só com contagens. O fluxo contra o banco está em
 * `tests/integration/finance/daily.test.ts`.
 */

const ZERO: FinanceDailyCounts = {
  generated: 0,
  recurrences: 0,
  locked: 0,
  failed: 0,
  adjustmentAlerts: 0,
  endAlerts: 0,
  issues: 0,
  materialized: 0,
};

describe('agendador financeiro-diario', () => {
  it('17 9 * * * (UTC) no job run-finance-daily da fila default, com disparo sem dados, no contrato das rotinas', () => {
    const definition = schedulers.find((item) => item.id === FINANCE_DAILY_SCHEDULER_ID);
    expect(definition).toMatchObject({
      id: 'financeiro-diario',
      job: JobName.RunFinanceDaily,
      pattern: '17 9 * * *',
      payload: {},
    });
    expect(FINANCE_DAILY_PATTERN).toBe('17 9 * * *');
    expect(jobDefinitions[JobName.RunFinanceDaily].queue).toBe(QueueName.Default);
    expect(parseJobPayload(JobName.RunFinanceDaily, {})).toEqual({});
    expect(() => parseJobPayload(JobName.RunFinanceDaily, { hoje: '2027-01-01' })).toThrow();
  });

  it('roda com a publicação automática desligada (fora de INSTAGRAM_ROUTINES)', () => {
    expect(isInstagramRoutine(FINANCE_DAILY_SCHEDULER_ID)).toBe(false);
    expect(activeSchedulers(schedulers, false).map((item) => item.id)).toContain(
      FINANCE_DAILY_SCHEDULER_ID,
    );
  });

  it('id determinístico do disparo pela CLI (o mesmo minuto não entra duas vezes na fila)', () => {
    expect(jobIdFor(JobName.RunFinanceDaily, 'cli', 123)).toBe('run-finance-daily-cli-123');
    expect(jobIdFor(JobName.RunFinanceDaily, 'cli', 123)).toBe(
      jobIdFor(JobName.RunFinanceDaily, 'cli', 123),
    );
  });
});

describe('fuso de Recife', () => {
  it('09:17 UTC é 06:17 em Recife (UTC−3, sem horário de verão), em qualquer época do ano', () => {
    expect(FINANCE_DAILY_LOCAL_TIME).toBe('06:17');
    for (const day of ['2027-01-15', '2027-07-15', '2027-11-03']) {
      const at = new Date(`${day}T09:17:00Z`);
      const local = new Intl.DateTimeFormat('pt-BR', {
        timeZone: 'America/Recife',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(at);
      expect(local).toBe('06:17');
      expect(financeDailyToday(at)).toBe(day);
    }
  });

  it('"hoje" é o dia de Recife: 02:59 UTC de 01/01 ainda é 31/12; 03:00 UTC já é o ano novo (TZ da máquina não importa)', () => {
    expect(financeDailyToday(new Date('2027-01-01T02:59:59Z'))).toBe('2026-12-31');
    expect(financeDailyToday(new Date('2027-01-01T03:00:00Z'))).toBe('2027-01-01');
    expect(localDateIn(new Date('2027-01-01T02:59:59Z'), 'UTC')).toBe('2027-01-01');
  });

  it('a virada do mês em Recife muda a janela do fee: 31/01 23:30 em Recife ainda não gera abril', () => {
    const plan = (now: Date) =>
      recurrencePlan({
        status: 'active',
        nextCompetence: '2027-04-01',
        endsOn: null,
        monthsAhead: 2,
        dueDay: 10,
        dueMonthOffset: 0,
        amounts: [{ validFrom: '2027-01-01', amountCents: 100 }],
        today: financeDailyToday(now),
      }).items.map((item) => item.competence);
    expect(plan(new Date('2027-02-01T02:30:00Z'))).toEqual([]);
    expect(plan(new Date('2027-02-01T03:30:00Z'))).toEqual(['2027-04-01']);
  });
});

describe('idempotência e duas rotinas', () => {
  it('aplicar o plano e rodar de novo (outra rotina, a mesma de novo ou a da CLI) não gera mês repetido', () => {
    const fee = {
      status: 'active' as const,
      nextCompetence: '2027-01-01',
      endsOn: null,
      monthsAhead: 2,
      dueDay: 31,
      dueMonthOffset: 0,
      amounts: [{ validFrom: '2027-01-01', amountCents: 300_000 }],
    };
    const generated: string[] = [];
    let cursor = fee.nextCompetence;
    // Duas rotinas "em paralelo" se enfileiram na trava do fee: a segunda lê o cursor da primeira.
    for (const run of [1, 2, 3]) {
      const plan = recurrencePlan({ ...fee, nextCompetence: cursor, today: '2027-01-05' });
      generated.push(...plan.items.map((item) => item.competence));
      cursor = plan.nextCompetence;
      expect(plan.items.length).toBe(run === 1 ? 3 : 0);
    }
    expect(generated).toEqual(['2027-01-01', '2027-02-01', '2027-03-01']);
    expect(new Set(generated).size).toBe(generated.length);
  });
});

describe('batimento e resumo', () => {
  it('a linha "financeiro" fica velha depois de 26 h (no limite ainda não)', () => {
    expect(FINANCE_HEARTBEAT_NAME).toBe('financeiro');
    expect(FINANCE_HEARTBEAT_STALE_HOURS).toBe(26);
    const now = new Date('2027-01-02T12:00:00Z');
    expect(isFinanceRoutineStale(null, now)).toBe(true);
    expect(isFinanceRoutineStale(new Date('2027-01-01T10:00:00Z'), now)).toBe(false);
    expect(isFinanceRoutineStale(new Date('2027-01-01T09:59:59Z'), now)).toBe(true);
  });

  it('situação: divergência vence falha parcial, que vence ok', () => {
    expect(financeDailyStatus(ZERO)).toBe(FINANCE_DAILY_STATUS.Ok);
    expect(financeDailyStatus({ ...ZERO, failed: 1 })).toBe('parcial');
    expect(financeDailyStatus({ ...ZERO, failed: 1, issues: 2 })).toBe('divergencia');
  });

  it('o resumo só tem contagens e diz o próximo passo', () => {
    expect(financeDailySummary(ZERO)).toBe(
      'Nenhuma parcela de fee nova; 0 avisos de reajuste e nenhum de fim; conferência sem divergência.',
    );
    const busy = financeDailySummary({
      ...ZERO,
      generated: 3,
      recurrences: 2,
      adjustmentAlerts: 1,
      endAlerts: 1,
      issues: 2,
      locked: 1,
    });
    expect(busy).toBe(
      '3 parcelas de fee geradas (2 fees); 1 aviso de reajuste e 1 de fim; a conferência achou 2 divergências: rode cli finance:check para ver quais. 1 fee ou aviso ficou para a próxima execução (veja o log do worker).',
    );
    expect(busy).not.toMatch(/R\$|@/);
    // F4-8: a rede de segurança só aparece quando materializou algo (só a contagem).
    expect(financeDailySummary({ ...ZERO, materialized: 2 })).toBe(
      'Nenhuma parcela de fee nova; 0 avisos de reajuste e nenhum de fim; conferência sem divergência. 2 orçamentos liberados viraram cobrança pela rede de segurança.',
    );
    expect(financeDailySummary({ ...ZERO, materialized: 1 })).toContain(
      ' 1 orçamento liberado virou cobrança pela rede de segurança.',
    );
  });

  it('linha da conferência para o terminal e contagem por tipo', () => {
    expect(
      financeCheckLine({
        kind: 'paid_sum',
        entryUlid: '01JABCDEFGHJKMNPQRSTVWXYZ0',
        code: '2027/0001',
        expected: 50_000,
        actual: 150_000,
      }),
    ).toMatch(
      /^Título 2027\/0001 \(01JABCDEFGHJKMNPQRSTVWXYZ0\): a soma dos recebimentos .+ \(esperado: R\$\s500,00; gravado: R\$\s1\.500,00\)\.$/,
    );
    expect(
      financeCheckLine({ kind: 'sequence_behind', year: 2027, expected: 12, actual: 10 }),
    ).toBe(
      'Numeração de 2027: o maior código de cobrança do ano passa do contador da numeração (o próximo código repetiria um que já existe) (esperado: 12; gravado: 10).',
    );
    expect(
      countIssuesByKind([{ kind: 'paid_sum' }, { kind: 'paid_sum' }, { kind: 'status' }]),
    ).toEqual({ paid_sum: 2, status: 1 });
  });
});
