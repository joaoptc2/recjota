import { describe, expect, it } from 'vitest';
import {
  applyBpsHalfUp,
  assertCents,
  BRL_SPACE,
  bpsToInput,
  centsToInput,
  formatBps,
  formatBrl,
  formatQuantityMilli,
  InvalidCentsError,
  MONEY_MESSAGES,
  milliToInput,
  multiplyMilliHalfUp,
  PERCENT_MESSAGES,
  parseBrlToCents,
  parseQuantityMilli,
  percentToBps,
  QUANTITY_MAX_MILLI,
  QUANTITY_MESSAGES,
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

describe('parseQuantityMilli (Fase 3)', () => {
  it('"1,5" → 1500 milésimos e as outras formas aceitas', () => {
    expect(parseQuantityMilli('1,5')).toEqual({ ok: true, milli: 1500 });
    expect(parseQuantityMilli('1')).toEqual({ ok: true, milli: 1000 });
    expect(parseQuantityMilli('0,25')).toEqual({ ok: true, milli: 250 });
    expect(parseQuantityMilli('2,125')).toEqual({ ok: true, milli: 2125 });
    expect(parseQuantityMilli('1.200')).toEqual({ ok: true, milli: 1_200_000 });
    expect(parseQuantityMilli(' 12 ')).toEqual({ ok: true, milli: 12_000 });
  });

  it('recusa ponto como vírgula, zero, negativo, mais de 3 casas e acima do teto', () => {
    expect(parseQuantityMilli('1.5')).toEqual({
      ok: false,
      message: QUANTITY_MESSAGES.invalid('1.5'),
    });
    expect(parseQuantityMilli('0')).toEqual({ ok: false, message: QUANTITY_MESSAGES.notPositive });
    expect(parseQuantityMilli('0,0001').ok).toBe(false);
    expect(parseQuantityMilli('-1')).toEqual({ ok: false, message: QUANTITY_MESSAGES.notPositive });
    expect(parseQuantityMilli('')).toEqual({ ok: false, message: QUANTITY_MESSAGES.empty });
    expect(parseQuantityMilli('100.001')).toEqual({
      ok: false,
      message: QUANTITY_MESSAGES.tooLarge,
    });
    expect(parseQuantityMilli('100.000')).toEqual({ ok: true, milli: QUANTITY_MAX_MILLI });
  });

  it('formatQuantityMilli e milliToInput são o inverso', () => {
    expect(formatQuantityMilli(1500)).toBe('1,5');
    expect(formatQuantityMilli(1000)).toBe('1');
    expect(formatQuantityMilli(250)).toBe('0,25');
    expect(formatQuantityMilli(1_200_000)).toBe('1.200');
    expect(milliToInput(1_200_500)).toBe('1200,5');
    for (const milli of [1, 250, 1000, 1500, 2125, 1_200_000]) {
      expect(parseQuantityMilli(milliToInput(milli))).toEqual({ ok: true, milli });
    }
  });
});

describe('multiplyMilliHalfUp e applyBpsHalfUp (BigInt, meio para cima)', () => {
  it('linha: R$ 33,33 × 1,5 = R$ 49,995 → R$ 50,00', () => {
    expect(multiplyMilliHalfUp(3333, 1500)).toBe(5000);
    expect(multiplyMilliHalfUp(3333, 1000)).toBe(3333);
    expect(multiplyMilliHalfUp(1, 500)).toBe(1); // 0,5 centavo sobe
    expect(multiplyMilliHalfUp(1, 499)).toBe(0);
  });

  it('percentual: 10% de R$ 8.400,00; 4,62% de R$ 1,00 = 4,62 centavos → 5', () => {
    expect(applyBpsHalfUp(840_000, 1000)).toBe(84_000);
    expect(applyBpsHalfUp(100, 462)).toBe(5);
    expect(applyBpsHalfUp(50, 100)).toBe(1); // 0,5 sobe
    expect(applyBpsHalfUp(49, 100)).toBe(0);
    expect(applyBpsHalfUp(0, 10_000)).toBe(0);
  });

  it('valores grandes sem perder precisão (sem ponto flutuante)', () => {
    expect(multiplyMilliHalfUp(1_000_000_000, QUANTITY_MAX_MILLI)).toBe(100_000_000_000_000);
    expect(applyBpsHalfUp(9_007_199_254_740_991, 10_000)).toBe(9_007_199_254_740_991);
  });

  it('recusa entrada inválida', () => {
    expect(() => multiplyMilliHalfUp(-1, 1000)).toThrow(InvalidCentsError);
    expect(() => multiplyMilliHalfUp(100, 1.5)).toThrow(RangeError);
    expect(() => applyBpsHalfUp(100, -1)).toThrow(RangeError);
  });
});

describe('percentToBps', () => {
  it('"4,62" → 462 e as outras formas', () => {
    expect(percentToBps('4,62')).toEqual({ ok: true, bps: 462 });
    expect(percentToBps('10')).toEqual({ ok: true, bps: 1000 });
    expect(percentToBps('2,5%')).toEqual({ ok: true, bps: 250 });
    expect(percentToBps('0')).toEqual({ ok: true, bps: 0 });
    expect(percentToBps('100')).toEqual({ ok: true, bps: 10_000 });
  });

  it('recusa ponto como vírgula, mais de 2 casas, negativo e acima do teto', () => {
    expect(percentToBps('4.62')).toEqual({ ok: false, message: PERCENT_MESSAGES.invalid('4.62') });
    expect(percentToBps('4,625').ok).toBe(false);
    expect(percentToBps('-1')).toEqual({ ok: false, message: PERCENT_MESSAGES.negative });
    expect(percentToBps('')).toEqual({ ok: false, message: PERCENT_MESSAGES.empty });
    expect(percentToBps('100,01')).toEqual({
      ok: false,
      message: PERCENT_MESSAGES.tooLarge('100%'),
    });
    expect(percentToBps('11', { maxBps: 1000 })).toEqual({
      ok: false,
      message: 'O percentual vai até 10%. Confira o número e tente de novo.',
    });
  });

  it('formatBps e bpsToInput', () => {
    expect(formatBps(462)).toBe('4,62%');
    expect(formatBps(1000)).toBe('10%');
    expect(formatBps(250)).toBe('2,5%');
    expect(bpsToInput(5)).toBe('0,05');
    for (const bps of [0, 5, 250, 462, 1000, 10_000]) {
      expect(percentToBps(bpsToInput(bps))).toEqual({ ok: true, bps });
    }
  });
});
