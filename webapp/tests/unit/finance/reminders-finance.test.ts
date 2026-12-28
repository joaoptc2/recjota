import { describe, expect, it } from 'vitest';
import { AGENCY_TIMEZONE, endOfAgencyDay } from '@/shared/rules/agency-time';
import {
  dueFinanceReminder,
  FINANCE_REMINDER_CATCH_UP_DAYS,
  FINANCE_REMINDER_OFFSET_LABELS,
  FINANCE_REMINDER_OFFSETS,
  FINANCE_REMINDER_TIME,
  financeReminderSkip,
  financeReminderStages,
  normalizeReminderOffsets,
} from '@/shared/rules/finance';
import { reminderStageStarts } from '@/shared/rules/reminders';

/**
 * Régua de cobrança (ESPEC-FASES-2-4, F-D20, A.11 e H.8): −3, 0, +3 e +10 dias do vencimento, às
 * 09:10 de Recife (UTC−3, sem horário de verão), com 2 dias de atraso aceito. O agendador
 * `lembrar-cobrancas` roda às 12:10 UTC.
 */

const ALL = [...FINANCE_REMINDER_OFFSETS];
const DUE = '2027-01-10';

function due(now: string, sent: number[] = [], offsets: number[] = ALL, dueOn = DUE) {
  return dueFinanceReminder({ now: new Date(now), dueOn, offsets, sentOffsets: sent });
}

describe('régua de cobrança', () => {
  it('os dias e a hora da régua (F-D20)', () => {
    expect(ALL).toEqual([-3, 0, 3, 10]);
    expect(FINANCE_REMINDER_TIME).toBe('09:10');
    expect(FINANCE_REMINDER_CATCH_UP_DAYS).toBe(2);
    expect(Object.values(FINANCE_REMINDER_OFFSET_LABELS)).toHaveLength(4);
  });

  it('cada estágio começa às 09:10 de Recife (12:10 UTC) do seu dia', () => {
    const starts = reminderStageStarts(
      endOfAgencyDay(DUE),
      financeReminderStages(ALL),
      AGENCY_TIMEZONE,
    ).map((date) => date.toISOString());
    expect(starts).toEqual([
      '2027-01-07T12:10:00.000Z',
      '2027-01-10T12:10:00.000Z',
      '2027-01-13T12:10:00.000Z',
      '2027-01-20T12:10:00.000Z',
    ]);
  });

  it('manda cada estágio no seu dia e não repete o já reivindicado', () => {
    expect(due('2027-01-07T12:09:59Z')).toBeNull();
    expect(due('2027-01-07T12:10:00Z')).toEqual({ offsetDays: -3, stageDueOn: DUE });
    expect(due('2027-01-07T12:10:00Z', [-3])).toBeNull();
    expect(due('2027-01-10T12:10:00Z', [-3])).toEqual({ offsetDays: 0, stageDueOn: DUE });
    expect(due('2027-01-10T12:10:00Z', [-3, 0])).toBeNull();
    expect(due('2027-01-13T12:10:00Z', [-3, 0])).toEqual({ offsetDays: 3, stageDueOn: DUE });
    expect(due('2027-01-20T12:10:00Z', [-3, 0, 3])).toEqual({ offsetDays: 10, stageDueOn: DUE });
    expect(due('2027-01-20T12:10:00Z', [-3, 0, 3, 10])).toBeNull();
  });

  it('o lembrete "no dia" vale até o fim do dia do vencimento em Recife', () => {
    // 23:59:59 de 10/01 em Recife = 02:59:59 de 11/01 em UTC.
    expect(due('2027-01-11T02:59:59Z', [-3])).toEqual({ offsetDays: 0, stageDueOn: DUE });
    expect(due('2027-01-11T03:00:00Z', [-3])).toBeNull();
  });

  it('atraso aceito de 2 dias: fila parada não manda lembrete velho', () => {
    expect(due('2027-01-09T12:09:00Z')).toEqual({ offsetDays: -3, stageDueOn: DUE });
    expect(due('2027-01-09T12:11:00Z')).toBeNull();
    expect(due('2027-01-15T12:10:00Z', [-3, 0])).toEqual({ offsetDays: 3, stageDueOn: DUE });
    expect(due('2027-01-15T12:11:00Z', [-3, 0])).toBeNull();
  });

  it('com a fila parada, só o estágio mais adiantado sai (nunca três de uma vez)', () => {
    expect(due('2027-01-13T12:10:00Z')).toEqual({ offsetDays: 3, stageDueOn: DUE });
  });

  it('virada do dia em Recife: 23:59 do dia 9 ainda não é o dia do vencimento', () => {
    expect(due('2027-01-10T02:59:00Z', [-3])).toBeNull();
    expect(due('2027-01-10T03:00:00Z', [-3])).toBeNull();
    expect(due('2027-01-10T12:10:00Z', [-3])).toEqual({ offsetDays: 0, stageDueOn: DUE });
  });

  it('só os dias ligados nas configurações; nenhum dia = nada', () => {
    expect(due('2027-01-07T12:10:00Z', [], [0, 10])).toBeNull();
    expect(due('2027-01-10T12:10:00Z', [], [0, 10])).toEqual({ offsetDays: 0, stageDueOn: DUE });
    expect(due('2027-01-10T12:10:00Z', [], [])).toBeNull();
  });

  it('mudar o vencimento reabre a régua (a chave do estágio leva o vencimento)', () => {
    expect(due('2027-01-17T12:10:00Z', [], ALL, '2027-01-20')).toEqual({
      offsetDays: -3,
      stageDueOn: '2027-01-20',
    });
  });

  it('dias fora da régua saem; a ordem e a repetição não importam', () => {
    expect(normalizeReminderOffsets([10, -3, -3, 7, 0])).toEqual([-3, 0, 10]);
    expect(financeReminderStages([3, 10])).toEqual([
      { offsetDays: 3, notBeforeLocal: '09:10' },
      { offsetDays: 10, notBeforeLocal: '09:10' },
    ]);
  });
});

describe('quem fica fora da régua (H.8)', () => {
  const ok = {
    direction: 'receivable' as const,
    status: 'open' as const,
    clientActive: true,
    remindersEnabled: true,
    contactEmail: 'financeiro@padaria.com.br',
    profileRemindersEnabled: true,
    remindersPaused: false,
    snoozedUntil: null,
    today: '2027-01-10',
  };

  it('só a receber em aberto, cliente ativo, régua ligada, e-mail e sem pausa', () => {
    expect(financeReminderSkip(ok)).toBeNull();
    expect(financeReminderSkip({ ...ok, direction: 'payable' })).toBe('not_receivable');
    expect(financeReminderSkip({ ...ok, status: 'paid' })).toBe('not_open');
    expect(financeReminderSkip({ ...ok, status: 'canceled' })).toBe('not_open');
    expect(financeReminderSkip({ ...ok, clientActive: false })).toBe('client_inactive');
    expect(financeReminderSkip({ ...ok, remindersEnabled: false })).toBe('reminders_off');
    expect(financeReminderSkip({ ...ok, contactEmail: null })).toBe('no_email');
    expect(financeReminderSkip({ ...ok, contactEmail: '  ' })).toBe('no_email');
    expect(financeReminderSkip({ ...ok, profileRemindersEnabled: false })).toBe('profile_off');
    expect(financeReminderSkip({ ...ok, remindersPaused: true })).toBe('paused');
    expect(financeReminderSkip({ ...ok, snoozedUntil: '2027-01-10' })).toBe('snoozed');
    expect(financeReminderSkip({ ...ok, snoozedUntil: '2027-01-09' })).toBeNull();
  });
});
