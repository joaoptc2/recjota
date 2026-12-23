import { describe, expect, it } from 'vitest';
import {
  assertCents,
  BRL_SPACE,
  centsToInput,
  formatBrl,
  InvalidCentsError,
  MONEY_MESSAGES,
  parseBrlToCents,
} from '@/shared/rules/money';

/** Dinheiro em centavos e BRL (ESPEC-FASES-2-4, A.9). */

/** O espaço depois do "R$" é o não separável; nos testes, comparamos com espaço comum. */
const plain = (text: string) => text.replaceAll(BRL_SPACE, ' ');

describe('formatBrl', () => {
  it('formata com milhar e centavos só com inteiros', () => {
    expect(plain(formatBrl(123456))).toBe('R$ 1.234,56');
    expect(plain(formatBrl(0))).toBe('R$ 0,00');
    expect(plain(formatBrl(5))).toBe('R$ 0,05');
    expect(plain(formatBrl(4000))).toBe('R$ 40,00');
    expect(plain(formatBrl(100_000_000))).toBe('R$ 1.000.000,00');
    expect(plain(formatBrl(-150))).toBe('-R$ 1,50');
    expect(formatBrl(4000)).toContain(BRL_SPACE);
  });

  it('valor que não é inteiro seguro é bug de quem chamou', () => {
    expect(() => formatBrl(12.5)).toThrow(InvalidCentsError);
    expect(() => formatBrl(Number.NaN)).toThrow(InvalidCentsError);
    expect(() => formatBrl(Number.MAX_SAFE_INTEGER + 2)).toThrow(InvalidCentsError);
  });
});

describe('parseBrlToCents', () => {
  it('aceita "1.234,56", "1234,56", "R$ 1.234,56", "1234" e uma casa decimal', () => {
    expect(parseBrlToCents('1.234,56')).toEqual({ ok: true, cents: 123456 });
    expect(parseBrlToCents('1234,56')).toEqual({ ok: true, cents: 123456 });
    expect(parseBrlToCents('R$ 1.234,56')).toEqual({ ok: true, cents: 123456 });
    expect(parseBrlToCents(`R$${BRL_SPACE}12,5`)).toEqual({ ok: true, cents: 1250 });
    expect(parseBrlToCents('1234')).toEqual({ ok: true, cents: 123400 });
    expect(parseBrlToCents('  0,5 ')).toEqual({ ok: true, cents: 50 });
    expect(parseBrlToCents('0')).toEqual({ ok: true, cents: 0 });
    expect(parseBrlToCents('1.000.000,00')).toEqual({ ok: true, cents: 100_000_000 });
  });

  it('recusa ponto como decimal, milhar torto, mais de 2 casas e negativo, dizendo o que fazer', () => {
    expect(parseBrlToCents('12.5')).toEqual({
      ok: false,
      message: 'Não entendemos o valor "12.5". Use vírgula para os centavos, como em 12,50.',
    });
    for (const text of ['1,234', '12,345', '1.23,45', '12,', ',5', 'abc', '1 2']) {
      const result = parseBrlToCents(text);
      expect(result.ok, text).toBe(false);
    }
    expect(parseBrlToCents('-5')).toEqual({ ok: false, message: MONEY_MESSAGES.negative });
    expect(parseBrlToCents('')).toEqual({ ok: false, message: MONEY_MESSAGES.empty });
    expect(parseBrlToCents('R$ ')).toEqual({ ok: false, message: MONEY_MESSAGES.empty });
    expect(parseBrlToCents('99999999999999,00')).toEqual({
      ok: false,
      message: MONEY_MESSAGES.tooLarge,
    });
  });

  it('volta e ida: o que o campo mostra é lido de novo igual', () => {
    for (const cents of [0, 1, 99, 100, 4000, 123456, 987654321]) {
      expect(parseBrlToCents(centsToInput(cents))).toEqual({ ok: true, cents });
      expect(parseBrlToCents(formatBrl(cents))).toEqual({ ok: true, cents });
    }
  });
});

describe('assertCents e centsToInput', () => {
  it('assertCents: inteiro seguro e não negativo', () => {
    expect(assertCents(0)).toBe(0);
    expect(assertCents(4000)).toBe(4000);
    expect(() => assertCents(-1)).toThrow(InvalidCentsError);
    expect(() => assertCents(1.5)).toThrow(InvalidCentsError);
    expect(() => assertCents(Number('4000' as unknown as number) + 0.1)).toThrow(InvalidCentsError);
  });

  it('centsToInput: o valor para o campo, sem milhar e com vírgula', () => {
    expect(centsToInput(123456)).toBe('1234,56');
    expect(centsToInput(5)).toBe('0,05');
    expect(centsToInput(4000)).toBe('40,00');
    expect(() => centsToInput(-1)).toThrow(InvalidCentsError);
  });
});
