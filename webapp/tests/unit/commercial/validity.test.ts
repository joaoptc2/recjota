import { describe, expect, it } from 'vitest';
import {
  calendarDaysUntil,
  expiresWithinDays,
  isQuoteExpired,
  QUOTE_VALIDITY,
  quoteLinkExpiresAt,
  quoteValidity,
  signingDeadlineAt,
} from '@/shared/rules/commercial/validity';

/** Validade de 15 dias corridos até 23:59:59 de Recife (ESPEC-FASES-2-4, C-D3 e G.10). */
describe('quoteValidity', () => {
  it('enviado em 24/12/2026 com 15 dias vale até 08/01/2027 23:59:59.999 de Recife', () => {
    const validity = quoteValidity(new Date('2026-12-24T13:44:00Z'), 15);
    expect(validity.issuedOn).toBe('2026-12-24');
    expect(validity.validUntil).toBe('2027-01-08');
    // 23:59:59.999 em Recife (UTC−3) = 02:59:59.999 do dia seguinte em UTC.
    expect(validity.expiresAt.toISOString()).toBe('2027-01-09T02:59:59.999Z');
  });

  it('envio às 23:30 de Recife conta o dia de Recife (já é amanhã em UTC)', () => {
    const validity = quoteValidity(new Date('2026-12-25T02:30:00Z'), 15);
    expect(validity.issuedOn).toBe('2026-12-24');
    expect(validity.validUntil).toBe('2027-01-08');
  });

  it('padrão 15, faixa de 1 a 90 dias', () => {
    expect(QUOTE_VALIDITY.defaultDays).toBe(15);
    expect(() => quoteValidity(new Date(), 0)).toThrow(RangeError);
    expect(() => quoteValidity(new Date(), 91)).toThrow(RangeError);
    expect(quoteValidity(new Date('2026-01-31T15:00:00Z'), 1).validUntil).toBe('2026-02-01');
  });
});

describe('vencimento', () => {
  const { expiresAt, validUntil } = quoteValidity(new Date('2026-12-24T13:44:00Z'), 15);

  it('às 23:59:59 do último dia ainda vale; um milissegundo depois do fim, venceu', () => {
    expect(isQuoteExpired(expiresAt, new Date('2027-01-09T02:59:59.000Z'))).toBe(false);
    expect(isQuoteExpired(expiresAt, expiresAt)).toBe(false);
    expect(isQuoteExpired(expiresAt, new Date(expiresAt.getTime() + 1))).toBe(true);
  });

  it('o link abre (só para ler) por mais 30 dias', () => {
    expect(quoteLinkExpiresAt(expiresAt).toISOString()).toBe('2027-02-08T02:59:59.999Z');
  });

  it('"vence em 3 dias" pelo calendário de Recife', () => {
    expect(calendarDaysUntil(validUntil, new Date('2027-01-05T12:00:00Z'))).toBe(3);
    expect(expiresWithinDays(validUntil, expiresAt, new Date('2027-01-05T12:00:00Z'))).toBe(true);
    expect(expiresWithinDays(validUntil, expiresAt, new Date('2027-01-04T12:00:00Z'))).toBe(false);
    expect(expiresWithinDays(validUntil, expiresAt, new Date('2027-01-08T20:00:00Z'))).toBe(true);
    expect(expiresWithinDays(validUntil, expiresAt, new Date('2027-01-09T04:00:00Z'))).toBe(false);
  });

  it('prazo para assinar: fim do dia de Recife', () => {
    expect(signingDeadlineAt(new Date('2026-12-24T13:44:00Z'), 30).toISOString()).toBe(
      '2027-01-24T02:59:59.999Z',
    );
    expect(() => signingDeadlineAt(new Date(), 0)).toThrow(RangeError);
  });
});
