import { describe, expect, it } from 'vitest';
import {
  formatCentsCsv,
  InvalidCentsError,
  splitCents,
  splitWithDownPayment,
} from '@/shared/rules/money';

/**
 * Dinheiro do financeiro (ESPEC-FASES-2-4, A.9 e H.11): divisão em parcelas pelo maior resto
 * (centavos que sobram nas primeiras), sinal em pontos-base e o valor do CSV do contador. A soma
 * das partes é sempre o total.
 */

const sum = (parts: number[]) => parts.reduce((total, part) => total + part, 0);

describe('splitCents', () => {
  it('divide igual e manda os centavos que sobram para as primeiras', () => {
    expect(splitCents(10_000, 3)).toEqual([3334, 3333, 3333]);
    expect(splitCents(100, 7)).toEqual([15, 15, 14, 14, 14, 14, 14]);
    expect(splitCents(150_000, 3)).toEqual([50_000, 50_000, 50_000]);
    expect(splitCents(1, 1)).toEqual([1]);
  });

  it('a soma é sempre o total, de 1 a 36 parcelas, e as partes diferem no máximo 1 centavo', () => {
    for (const total of [0, 1, 2, 99, 100, 101, 123_457, 999_999_999]) {
      for (let parts = 1; parts <= 36; parts++) {
        const split = splitCents(total, parts);
        expect(split).toHaveLength(parts);
        expect(sum(split)).toBe(total);
        expect(Math.max(...split) - Math.min(...split)).toBeLessThanOrEqual(1);
        // Em ordem não crescente: os centavos extras ficam nas primeiras.
        expect([...split].sort((a, b) => b - a)).toEqual(split);
      }
    }
  });

  it('valor menor que as parcelas deixa partes zeradas (quem cria parcelas recusa antes)', () => {
    expect(splitCents(2, 3)).toEqual([1, 1, 0]);
    expect(splitCents(0, 3)).toEqual([0, 0, 0]);
  });

  it('recusa quantidade de parcelas inválida e valor que não é centavos', () => {
    expect(() => splitCents(100, 0)).toThrow(RangeError);
    expect(() => splitCents(100, 1.5)).toThrow(RangeError);
    expect(() => splitCents(100, -2)).toThrow(RangeError);
    expect(() => splitCents(-1, 2)).toThrow(InvalidCentsError);
    expect(() => splitCents(10.5, 2)).toThrow(InvalidCentsError);
  });
});

describe('splitWithDownPayment', () => {
  it('a primeira é o sinal e o resto se divide nas outras (H.2.2-C)', () => {
    expect(splitWithDownPayment(150_000, 3, 5000)).toEqual([75_000, 37_500, 37_500]);
    expect(splitWithDownPayment(100_000, 3, 3000)).toEqual([30_000, 35_000, 35_000]);
    // Sinal de 33,33% de R$ 100,00 = R$ 33,33; R$ 66,67 em 3: 22,23 + 22,22 + 22,22.
    expect(splitWithDownPayment(10_000, 4, 3333)).toEqual([3333, 2223, 2222, 2222]);
  });

  it('o sinal arredonda meio para cima', () => {
    expect(splitWithDownPayment(101, 2, 5000)).toEqual([51, 50]);
    expect(splitWithDownPayment(99, 2, 5000)).toEqual([50, 49]);
  });

  it('sinal 0% é a divisão igual; com uma parcela só, o sinal não se aplica', () => {
    expect(splitWithDownPayment(100_000, 36, 0)).toEqual(splitCents(100_000, 36));
    expect(splitWithDownPayment(100_000, 1, 3000)).toEqual([100_000]);
    expect(splitWithDownPayment(100_000, 1, 10_000)).toEqual([100_000]);
  });

  it('sinal 100% com mais de uma parcela deixa as outras zeradas (a regra do plano recusa)', () => {
    expect(splitWithDownPayment(100_000, 3, 10_000)).toEqual([100_000, 0, 0]);
  });

  it('a soma é sempre o total, em 36 parcelas e com qualquer sinal', () => {
    for (const total of [1, 37, 100, 99_999, 150_000, 999_999_999]) {
      for (const bps of [0, 1, 999, 3333, 5000, 9999, 10_000]) {
        for (const parts of [1, 2, 3, 12, 36]) {
          expect(sum(splitWithDownPayment(total, parts, bps)), `${total}/${parts}/${bps}`).toBe(
            total,
          );
        }
      }
    }
  });

  it('recusa sinal fora de 0 a 10.000 pontos-base', () => {
    expect(() => splitWithDownPayment(100, 2, -1)).toThrow(RangeError);
    expect(() => splitWithDownPayment(100, 2, 10_001)).toThrow(RangeError);
    expect(() => splitWithDownPayment(100, 2, 12.5)).toThrow(RangeError);
    expect(() => splitWithDownPayment(100, 0, 0)).toThrow(RangeError);
  });
});

describe('formatCentsCsv', () => {
  it('vírgula decimal, duas casas, sem "R$" nem milhar', () => {
    expect(formatCentsCsv(150_000)).toBe('1500,00');
    expect(formatCentsCsv(5)).toBe('0,05');
    expect(formatCentsCsv(0)).toBe('0,00');
    expect(formatCentsCsv(123_456_789)).toBe('1234567,89');
    expect(formatCentsCsv(999_999_999_99)).toBe('999999999,99');
  });

  it('negativo leva o sinal na frente (saída de caixa, saldo no vermelho)', () => {
    expect(formatCentsCsv(-12_000)).toBe('-120,00');
    expect(formatCentsCsv(-5)).toBe('-0,05');
  });

  it('recusa o que não é inteiro seguro', () => {
    expect(() => formatCentsCsv(1.5)).toThrow(InvalidCentsError);
    expect(() => formatCentsCsv(Number.NaN)).toThrow(InvalidCentsError);
    expect(() => formatCentsCsv(2 ** 60)).toThrow(InvalidCentsError);
  });
});
