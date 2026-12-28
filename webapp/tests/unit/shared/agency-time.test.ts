import { describe, expect, it } from 'vitest';
import {
  AGENCY_TIMEZONE,
  addCalendarDays,
  agencyToday,
  agencyYear,
  endOfAgencyDay,
  endOfLocalDay,
  localDateIn,
  startOfLocalDay,
} from '@/shared/rules/agency-time';

/** Fuso da agência e dias de calendário (ESPEC-FASES-2-4, A.8). */
describe('agency-time', () => {
  it('a agência fica em Recife (sem horário de verão)', () => {
    expect(AGENCY_TIMEZONE).toBe('America/Recife');
  });

  it('"hoje" e o ano são os de Recife, não os do UTC', () => {
    expect(agencyToday(new Date('2026-12-31T02:30:00Z'))).toBe('2026-12-30');
    expect(agencyToday(new Date('2026-12-31T03:00:00Z'))).toBe('2026-12-31');
    expect(agencyYear(new Date('2027-01-01T02:59:59Z'))).toBe(2026);
    expect(agencyYear(new Date('2027-01-01T03:00:00Z'))).toBe(2027);
  });

  it('fim do dia da agência e início/fim do dia em outro fuso', () => {
    expect(endOfAgencyDay('2026-03-10').toISOString()).toBe('2026-03-11T02:59:59.999Z');
    expect(startOfLocalDay('2026-03-10', 'America/Noronha').toISOString()).toBe(
      '2026-03-10T02:00:00.000Z',
    );
    expect(endOfLocalDay('2026-03-10', 'America/Manaus').toISOString()).toBe(
      '2026-03-11T03:59:59.999Z',
    );
    expect(localDateIn(new Date('2026-03-11T01:30:00Z'), 'America/Sao_Paulo')).toBe('2026-03-10');
  });

  it('dia de 23 horas (horário de verão em Nova York) continua com início e fim certos', () => {
    expect(startOfLocalDay('2026-03-08', 'America/New_York').toISOString()).toBe(
      '2026-03-08T05:00:00.000Z',
    );
    expect(endOfLocalDay('2026-03-08', 'America/New_York').toISOString()).toBe(
      '2026-03-09T03:59:59.999Z',
    );
  });

  it('addCalendarDays atravessa mês, ano bissexto e volta para trás', () => {
    expect(addCalendarDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addCalendarDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addCalendarDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addCalendarDays('2026-03-10', 90)).toBe('2026-06-08');
  });

  it('data fora do formato ou que não existe: RangeError', () => {
    expect(() => addCalendarDays('2026-02-30', 1)).toThrow(RangeError);
    expect(() => startOfLocalDay('2026-3-1', AGENCY_TIMEZONE)).toThrow(RangeError);
    expect(() => endOfAgencyDay('ontem')).toThrow(RangeError);
  });
});
