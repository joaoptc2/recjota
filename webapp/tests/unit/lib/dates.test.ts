import { describe, expect, it, vi } from 'vitest';
import {
  EMPTY_DATE,
  formatCalendarDate,
  formatDate,
  formatDateTime,
  formatLocalWithUtc,
  formatRelative,
  formatTime,
  resolveTimeZone,
  timezoneLabel,
  toDate,
  toLocalInputValue,
  toUtc,
} from '@/server/lib/dates';
import { resetEnvCache } from '@/server/lib/env';
import { ValidationError } from '@/server/lib/errors';

// 02:30 UTC de 1º de janeiro = 23:30 de 31/12 em Brasília (UTC-3).
const instant = new Date('2026-01-01T02:30:00Z');

describe('formatação no fuso do cliente', () => {
  it('formata data e hora em pt-BR no fuso informado', () => {
    expect(formatDateTime(instant, 'America/Sao_Paulo')).toBe('31/12/2025 23:30');
    expect(formatDate(instant, 'America/Sao_Paulo')).toBe('31/12/2025');
    expect(formatTime(instant, 'America/Sao_Paulo')).toBe('23:30');
    expect(formatDateTime(instant, 'UTC')).toBe('01/01/2026 02:30');
    expect(formatDateTime(instant, 'Asia/Tokyo')).toBe('01/01/2026 11:30');
  });

  it('não depende do fuso da máquina', () => {
    // vitest.config.ts roda os testes com TZ=America/Manaus (UTC-4).
    expect(process.env.TZ).toBe('America/Manaus');
    expect(formatDateTime('2026-07-10T15:00:00Z', 'America/Sao_Paulo')).toBe('10/07/2026 12:00');
  });

  it('usa o fuso padrão da agência quando o fuso é ausente ou inválido', () => {
    expect(resolveTimeZone(undefined)).toBe('America/Sao_Paulo');
    expect(resolveTimeZone('Marte/Base')).toBe('America/Sao_Paulo');
    expect(formatDateTime(instant)).toBe('31/12/2025 23:30');
    vi.stubEnv('AGENCY_DEFAULT_TIMEZONE', 'Europe/Lisbon');
    resetEnvCache();
    expect(formatDateTime(instant, null)).toBe('01/01/2026 02:30');
  });

  it('mostra traço para data ausente ou inválida', () => {
    expect(formatDateTime(null)).toBe(EMPTY_DATE);
    expect(formatDate(undefined)).toBe(EMPTY_DATE);
    expect(formatTime('não é data')).toBe(EMPTY_DATE);
    expect(toDate('')).toBeNull();
  });

  it('aceita string ISO e timestamp', () => {
    expect(formatDateTime(instant.toISOString(), 'UTC')).toBe('01/01/2026 02:30');
    expect(formatDateTime(instant.getTime(), 'UTC')).toBe('01/01/2026 02:30');
  });
});

describe('formatRelative', () => {
  const now = new Date('2026-06-01T12:00:00Z');

  it('descreve passado e futuro em pt-BR', () => {
    expect(formatRelative(new Date('2026-06-01T11:55:00Z'), now)).toBe('há 5 minutos');
    expect(formatRelative(new Date('2026-06-03T12:00:00Z'), now)).toBe('em 2 dias');
    expect(formatRelative(null, now)).toBe(EMPTY_DATE);
  });
});

describe('timezoneLabel', () => {
  it('chama America/Sao_Paulo de horário de Brasília', () => {
    expect(timezoneLabel('America/Sao_Paulo')).toBe('horário de Brasília');
    expect(timezoneLabel('America/New_York')).toBe('America/New York');
  });

  it('mostra local e UTC juntos', () => {
    expect(formatLocalWithUtc(instant, 'America/Sao_Paulo')).toBe(
      '31/12/2025 23:30 (horário de Brasília) — 01/01/2026 02:30 UTC',
    );
  });
});

describe('toUtc (data digitada no fuso do cliente)', () => {
  it('converte o horário de Brasília para UTC', () => {
    expect(toUtc('2026-12-31T18:00', 'America/Sao_Paulo').toISOString()).toBe(
      '2026-12-31T21:00:00.000Z',
    );
  });

  it('respeita horário de verão de outros fusos', () => {
    expect(toUtc('2026-07-01T12:00', 'America/New_York').toISOString()).toBe(
      '2026-07-01T16:00:00.000Z',
    );
    expect(toUtc('2026-01-15T12:00', 'America/New_York').toISOString()).toBe(
      '2026-01-15T17:00:00.000Z',
    );
  });

  it('aceita segundos e é o inverso de toLocalInputValue', () => {
    expect(toUtc('2026-03-10T08:15:30', 'UTC').toISOString()).toBe('2026-03-10T08:15:30.000Z');
    const value = toLocalInputValue(instant, 'America/Sao_Paulo');
    expect(value).toBe('2025-12-31T23:30');
    expect(toUtc(value, 'America/Sao_Paulo').getTime()).toBe(instant.getTime());
    expect(toLocalInputValue(null)).toBe('');
  });

  it('recusa data inexistente ou fora do formato com ValidationError', () => {
    for (const value of [
      '2026-02-30T10:00',
      '2026-13-01T10:00',
      '2026-01-01T24:00',
      '31/12/2026 18:00',
      '',
    ]) {
      expect(() => toUtc(value, 'America/Sao_Paulo')).toThrow(ValidationError);
    }
    try {
      toUtc('2026-02-30T10:00', 'America/Sao_Paulo');
    } catch (error) {
      expect((error as ValidationError).message).toMatch(/Escolha a data e a hora de novo/);
    }
  });
});

describe('formatCalendarDate (coluna date, sem fuso)', () => {
  it('AAAA-MM-DD vira dd/mm/aaaa sem passar por fuso; vazio ou inválido vira traço', () => {
    expect(formatCalendarDate('2026-03-01')).toBe('01/03/2026');
    expect(formatCalendarDate(null)).toBe('—');
    expect(formatCalendarDate('01/03/2026')).toBe('—');
  });
});
