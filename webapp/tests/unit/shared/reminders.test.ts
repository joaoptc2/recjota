import { describe, expect, it } from 'vitest';
import {
  dueReminderStage,
  type ReminderStage,
  reminderStageStarts,
} from '@/shared/rules/reminders';

/**
 * Lembretes com prazo (ESPEC-FASES-2-4, A.11): o próximo estágio devido, no fuso de quem recebe,
 * com atraso máximo (uma fila parada não dispara três lembretes de uma vez).
 */

const STAGES: readonly ReminderStage[] = [
  { offsetDays: -3, notBeforeLocal: '09:00' },
  { offsetDays: 0, notBeforeLocal: '09:00' },
  { offsetDays: 2, notBeforeLocal: '09:00' },
];

// Prazo: 10/03/2026 23:59:59 em São Paulo (UTC−3) = 11/03 02:59:59Z (o dia em UTC já virou).
const DUE_SP = new Date('2026-03-11T02:59:59.999Z');

function stage(now: string, currentStage = 0, catchUpDays = 1, timeZone = 'America/Sao_Paulo') {
  return dueReminderStage({
    now: new Date(now),
    dueAt: DUE_SP,
    stages: STAGES,
    currentStage,
    timeZone,
    catchUpDays,
  });
}

describe('dueReminderStage', () => {
  it('os estágios contam da data local do prazo (não da data em UTC)', () => {
    expect(
      reminderStageStarts(DUE_SP, STAGES, 'America/Sao_Paulo').map((d) => d.toISOString()),
    ).toEqual(['2026-03-07T12:00:00.000Z', '2026-03-10T12:00:00.000Z', '2026-03-12T12:00:00.000Z']);
  });

  it('cada estágio vale a partir das 09:00 locais do dia dele', () => {
    expect(stage('2026-03-07T11:59:00Z')).toBeNull();
    expect(stage('2026-03-07T12:00:00Z')).toBe(1);
    expect(stage('2026-03-10T11:59:00Z', 1)).toBeNull();
    expect(stage('2026-03-10T12:00:00Z', 1)).toBe(2);
    expect(stage('2026-03-12T12:00:00Z', 2)).toBe(3);
    expect(stage('2026-03-12T12:00:00Z', 3)).toBeNull();
  });

  it('fila parada: manda só o estágio mais avançado, não os atrasados um a um', () => {
    expect(stage('2026-03-10T12:30:00Z', 0)).toBe(2);
  });

  it('estágio de antes do prazo (até o dia) não sai depois que o prazo passou', () => {
    expect(stage('2026-03-11T03:30:00Z', 1)).toBeNull();
    expect(stage('2026-03-11T03:30:00Z', 0)).toBeNull();
  });

  it('atraso maior que catchUpDays: não manda (lembrete velho não serve)', () => {
    expect(stage('2026-03-13T11:59:00Z', 2, 1)).toBe(3);
    expect(stage('2026-03-13T12:01:00Z', 2, 1)).toBeNull();
    expect(stage('2026-03-13T12:01:00Z', 2, 2)).toBe(3);
  });

  it('em Noronha (UTC−2) o mesmo prazo local começa uma hora antes em UTC', () => {
    const due = new Date('2026-03-11T01:59:59.999Z'); // 10/03 23:59:59 em Noronha
    expect(reminderStageStarts(due, STAGES, 'America/Noronha')[1]?.toISOString()).toBe(
      '2026-03-10T11:00:00.000Z',
    );
    expect(
      dueReminderStage({
        now: new Date('2026-03-10T11:00:00Z'),
        dueAt: due,
        stages: STAGES,
        currentStage: 1,
        timeZone: 'America/Noronha',
        catchUpDays: 1,
      }),
    ).toBe(2);
  });

  it('sem hora, o estágio vale da meia-noite local', () => {
    const starts = reminderStageStarts(DUE_SP, [{ offsetDays: -1 }], 'America/Sao_Paulo');
    expect(starts[0]?.toISOString()).toBe('2026-03-09T03:00:00.000Z');
  });

  it('estágios fora de ordem ou hora inválida: RangeError', () => {
    expect(() =>
      dueReminderStage({
        now: new Date('2026-03-10T12:00:00Z'),
        dueAt: DUE_SP,
        stages: [{ offsetDays: 0 }, { offsetDays: -3 }],
        currentStage: 0,
        timeZone: 'America/Sao_Paulo',
        catchUpDays: 1,
      }),
    ).toThrow(RangeError);
    expect(() =>
      reminderStageStarts(DUE_SP, [{ offsetDays: 0, notBeforeLocal: '9h' }], 'UTC'),
    ).toThrow(RangeError);
  });
});
