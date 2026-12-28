/**
 * Dinheiro em centavos e reais (ESPEC-FASES-2-4, A.9). Código puro (servidor e navegador).
 *
 * Todo valor em dinheiro é um inteiro de centavos (`bigint` no banco, lido como `number`; cabe
 * com folga em `Number.MAX_SAFE_INTEGER`). Nada aqui divide em ponto flutuante: "R$ 0,30" nunca
 * vira "R$ 0,29". As Fases 3 e 4 acrescentam quantidades, percentuais e divisões.
 */

/** Espaço não separável entre "R$" e o número (como o `Intl` do pt-BR: nunca quebra a linha). */
export const BRL_SPACE = '\u00a0';

/** Erro de valor que não é centavos válidos: é bug de quem chamou (ou dado corrompido). */
export class InvalidCentsError extends RangeError {
  constructor(value: unknown) {
    super(`"${String(value)}" não é um valor em centavos (inteiro seguro e não negativo).`);
    this.name = 'InvalidCentsError';
  }
}

/** Confere que o valor é centavos: inteiro seguro e não negativo. Devolve o próprio valor. */
export function assertCents(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new InvalidCentsError(value);
  }
  return value;
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/**
 * "R$ 1.234,56" a partir de centavos (com espaço não separável depois de "R$"). Negativo sai
 * como "-R$ 1,00" (o mesmo formato do `Intl` em pt-BR). Recusa o que não é inteiro seguro.
 */
export function formatBrl(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new InvalidCentsError(cents);
  }
  const negative = cents < 0;
  const absolute = Math.abs(cents);
  const reais = Math.trunc(absolute / 100);
  const rest = absolute - reais * 100;
  const text = `R$${BRL_SPACE}${groupThousands(String(reais))},${String(rest).padStart(2, '0')}`;
  return negative ? `-${text}` : text;
}

export type BrlParseResult = { ok: true; cents: number } | { ok: false; message: string };

export const MONEY_MESSAGES = Object.freeze({
  empty: 'Informe o valor, como em 12,50.',
  negative: 'O valor não pode ser negativo. Informe, por exemplo, 12,50.',
  tooLarge: 'O valor é grande demais. Confira os números e tente de novo.',
  invalid: (text: string) =>
    `Não entendemos o valor "${text}". Use vírgula para os centavos, como em 12,50.`,
});

/** Com pontos de milhar ("1.234.567,89") ou sem eles ("1234567,89"); até 2 casas depois da vírgula. */
const WITH_THOUSANDS = /^(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/;
const PLAIN = /^(\d+)(?:,(\d{1,2}))?$/;

/** Mais dígitos que isso já não cabe com segurança em centavos. */
const MAX_INTEGER_DIGITS = 13;

/**
 * Valor digitado em reais → centavos. Aceita "1.234,56", "1234,56", "R$ 1.234,56", "1234" e
 * "12,5" (12,50); recusa "12.5" (ponto como vírgula), "1,234" (mais de 2 casas), negativo e
 * qualquer outra coisa, com a mensagem que diz como digitar.
 */
export function parseBrlToCents(text: string): BrlParseResult {
  const original = text.trim();
  // O "R$" e os espaços em volta saem; espaço no meio do número não ("1 2" não vira 12).
  const value = original.replace(/^R\$/i, '').trim();
  if (value === '') {
    return { ok: false, message: MONEY_MESSAGES.empty };
  }
  if (/\s/.test(value)) {
    return { ok: false, message: MONEY_MESSAGES.invalid(original) };
  }
  if (value.startsWith('-')) {
    return { ok: false, message: MONEY_MESSAGES.negative };
  }
  const match = WITH_THOUSANDS.exec(value) ?? PLAIN.exec(value);
  if (match === null) {
    return { ok: false, message: MONEY_MESSAGES.invalid(original) };
  }
  const integerDigits = (match[1] ?? '').replaceAll('.', '').replace(/^0+(?=\d)/, '');
  if (integerDigits.length > MAX_INTEGER_DIGITS) {
    return { ok: false, message: MONEY_MESSAGES.tooLarge };
  }
  const decimals = (match[2] ?? '').padEnd(2, '0');
  const cents = Number(`${integerDigits}${decimals}`);
  if (!Number.isSafeInteger(cents)) {
    return { ok: false, message: MONEY_MESSAGES.tooLarge };
  }
  return { ok: true, cents };
}

/** Centavos → texto para o campo de edição ("1234,56", sem "R$" nem milhar), o inverso do parse. */
export function centsToInput(cents: number): string {
  assertCents(cents);
  const reais = Math.trunc(cents / 100);
  return `${reais},${String(cents - reais * 100).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Fase 3 (C0): quantidade fracionária em milésimos e percentual em pontos-base (A.3, itens 5 e 6).
// A conta é feita com `BigInt` e arredonda **meio para cima** (0,5 centavo vira 1): nenhum
// produto passa por ponto flutuante.

/** Quantidade máxima de um item: 100.000 unidades (60 itens nunca passam do inteiro seguro). */
export const QUANTITY_MAX_MILLI = 100_000_000;

export type QuantityParseResult = { ok: true; milli: number } | { ok: false; message: string };

export const QUANTITY_MESSAGES = Object.freeze({
  empty: 'Informe a quantidade, como em 1 ou 1,5.',
  notPositive: 'A quantidade precisa ser maior que zero. Informe, por exemplo, 1 ou 0,5.',
  tooLarge: 'A quantidade é grande demais (até 100.000). Confira os números e tente de novo.',
  invalid: (text: string) =>
    `Não entendemos a quantidade "${text}". Use vírgula para as casas decimais, como em 1,5.`,
});

const QUANTITY_WITH_THOUSANDS = /^(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,3}))?$/;
const QUANTITY_PLAIN = /^(\d+)(?:,(\d{1,3}))?$/;

/**
 * Quantidade digitada → milésimos: "1" → 1000, "1,5" → 1500, "0,25" → 250, "1.200" → 1200000.
 * Até 3 casas depois da vírgula; recusa "1.5" (ponto como vírgula), zero, negativo e acima de
 * `QUANTITY_MAX_MILLI`, com a mensagem que diz como digitar.
 */
export function parseQuantityMilli(text: string): QuantityParseResult {
  const original = text.trim();
  if (original === '') {
    return { ok: false, message: QUANTITY_MESSAGES.empty };
  }
  if (original.startsWith('-')) {
    return { ok: false, message: QUANTITY_MESSAGES.notPositive };
  }
  const match = QUANTITY_WITH_THOUSANDS.exec(original) ?? QUANTITY_PLAIN.exec(original);
  if (match === null) {
    return { ok: false, message: QUANTITY_MESSAGES.invalid(original) };
  }
  const integerDigits = (match[1] ?? '').replaceAll('.', '').replace(/^0+(?=\d)/, '');
  if (integerDigits.length > 9) {
    return { ok: false, message: QUANTITY_MESSAGES.tooLarge };
  }
  const milli = Number(`${integerDigits}${(match[2] ?? '').padEnd(3, '0')}`);
  if (milli <= 0) {
    return { ok: false, message: QUANTITY_MESSAGES.notPositive };
  }
  if (milli > QUANTITY_MAX_MILLI) {
    return { ok: false, message: QUANTITY_MESSAGES.tooLarge };
  }
  return { ok: true, milli };
}

function assertMilli(milli: number): void {
  if (!Number.isSafeInteger(milli) || milli < 0) {
    throw new RangeError(`"${String(milli)}" não é uma quantidade em milésimos.`);
  }
}

/** Milésimos → texto de leitura: 1500 → "1,5"; 1000 → "1"; 1200000 → "1.200"; 250 → "0,25". */
export function formatQuantityMilli(milli: number): string {
  assertMilli(milli);
  const units = Math.trunc(milli / 1000);
  const fraction = String(milli - units * 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  const integer = String(units).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return fraction === '' ? integer : `${integer},${fraction}`;
}

/** Milésimos → texto para o campo de edição (sem milhar), o inverso de `parseQuantityMilli`. */
export function milliToInput(milli: number): string {
  return formatQuantityMilli(milli).replaceAll('.', '');
}

/** `numerador / divisor` com BigInt, arredondando meio para cima (valores não negativos). */
function divideHalfUp(numerator: bigint, divisor: bigint): bigint {
  return (numerator * 2n + divisor) / (divisor * 2n);
}

function toSafeNumber(value: bigint, what: string): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) {
    throw new RangeError(`${what} passou do maior inteiro seguro.`);
  }
  return result;
}

/**
 * Centavos × quantidade em milésimos, meio para cima: o total da linha do orçamento
 * (R$ 33,33 × 1,5 = R$ 49,995 → R$ 50,00).
 */
export function multiplyMilliHalfUp(cents: number, milli: number): number {
  assertCents(cents);
  assertMilli(milli);
  return toSafeNumber(divideHalfUp(BigInt(cents) * BigInt(milli), 1000n), 'O total da linha');
}

/**
 * Centavos × pontos-base, meio para cima: 10% (1000) de R$ 8.400,00 = R$ 840,00; 4,62% (462) de
 * R$ 1,00 = R$ 0,05 (4,62 centavos). Pontos-base inteiros e não negativos.
 */
export function applyBpsHalfUp(cents: number, bps: number): number {
  assertCents(cents);
  if (!Number.isSafeInteger(bps) || bps < 0) {
    throw new RangeError(`"${String(bps)}" não é um percentual em pontos-base.`);
  }
  return toSafeNumber(divideHalfUp(BigInt(cents) * BigInt(bps), 10_000n), 'O valor do percentual');
}

/** 100% em pontos-base. */
export const BPS_HUNDRED_PERCENT = 10_000;

export type PercentParseResult = { ok: true; bps: number } | { ok: false; message: string };

export const PERCENT_MESSAGES = Object.freeze({
  empty: 'Informe o percentual, como em 4,62.',
  negative: 'O percentual não pode ser negativo. Informe, por exemplo, 4,62.',
  tooLarge: (max: string) => `O percentual vai até ${max}. Confira o número e tente de novo.`,
  invalid: (text: string) =>
    `Não entendemos o percentual "${text}". Use vírgula para as casas decimais, como em 4,62.`,
});

/**
 * Percentual digitado → pontos-base: "4,62" → 462, "10" → 1000, "2,5%" → 250, "0" → 0. Até 2
 * casas; recusa "4.62" (ponto como vírgula), negativo e acima de `maxBps` (padrão 100%).
 */
export function percentToBps(text: string, options: { maxBps?: number } = {}): PercentParseResult {
  const maxBps = options.maxBps ?? BPS_HUNDRED_PERCENT;
  const original = text.trim();
  const value = original.replace(/\s*%$/, '');
  if (value === '') {
    return { ok: false, message: PERCENT_MESSAGES.empty };
  }
  if (value.startsWith('-')) {
    return { ok: false, message: PERCENT_MESSAGES.negative };
  }
  const match = /^(\d{1,7})(?:,(\d{1,2}))?$/.exec(value);
  if (match === null) {
    return { ok: false, message: PERCENT_MESSAGES.invalid(original) };
  }
  const bps = Number(`${match[1]}${(match[2] ?? '').padEnd(2, '0')}`);
  if (bps > maxBps) {
    return { ok: false, message: PERCENT_MESSAGES.tooLarge(formatBps(maxBps)) };
  }
  return { ok: true, bps };
}

/** Pontos-base → "4,62%"; 1000 → "10%"; 250 → "2,5%". */
export function formatBps(bps: number): string {
  return `${bpsToInput(bps)}%`;
}

/** Pontos-base → texto do campo de edição ("4,62", "10", "2,5"), o inverso de `percentToBps`. */
export function bpsToInput(bps: number): string {
  if (!Number.isSafeInteger(bps) || bps < 0) {
    throw new RangeError(`"${String(bps)}" não é um percentual em pontos-base.`);
  }
  const integer = Math.trunc(bps / 100);
  const fraction = String(bps - integer * 100)
    .padStart(2, '0')
    .replace(/0+$/, '');
  return fraction === '' ? String(integer) : `${integer},${fraction}`;
}

// ---------------------------------------------------------------------------
// Fase 4 (F4-1; A.9): divisão em parcelas e o valor no CSV do contador. A soma das partes é
// sempre igual ao total, sem ponto flutuante.

function assertPartCount(parts: number): void {
  if (!Number.isSafeInteger(parts) || parts < 1) {
    throw new RangeError(`"${String(parts)}" não é uma quantidade de parcelas (inteiro ≥ 1).`);
  }
}

/**
 * Divide `totalCents` em `parts` partes pelo maior resto: cada parte leva o quociente inteiro e
 * os centavos que sobram vão, um a um, para as **primeiras** (R$ 100,00 em 3 = 33,34 + 33,33 +
 * 33,33). A soma é sempre o total. Parte zerada é possível (R$ 0,02 em 3 = 0,01 + 0,01 + 0,00):
 * quem cria parcelas recusa antes, com `installmentPlanProblem` (`finance.ts`).
 */
export function splitCents(totalCents: number, parts: number): number[] {
  assertCents(totalCents);
  assertPartCount(parts);
  const base = Math.trunc(totalCents / parts);
  const extra = totalCents - base * parts;
  return Array.from({ length: parts }, (_, index) => (index < extra ? base + 1 : base));
}

/**
 * Parcelas com sinal (H.2.2-C): a primeira é o sinal (`downPaymentBps` do total, meio para cima)
 * e o resto do total se divide igualmente nas outras `parts - 1` por `splitCents` (os centavos
 * que sobram nas primeiras). Sem sinal (0), é o próprio `splitCents`. Com uma parcela só, o sinal
 * não se aplica: a parcela é o total. A soma é sempre o total; sinal de 100% com mais de uma
 * parcela deixa as outras zeradas — `installmentPlanProblem` recusa antes.
 */
export function splitWithDownPayment(
  totalCents: number,
  parts: number,
  downPaymentBps: number,
): number[] {
  assertCents(totalCents);
  assertPartCount(parts);
  if (!Number.isSafeInteger(downPaymentBps) || downPaymentBps < 0 || downPaymentBps > 10_000) {
    throw new RangeError(`"${String(downPaymentBps)}" não é um sinal em pontos-base (0 a 10.000).`);
  }
  if (parts === 1) {
    return [totalCents];
  }
  if (downPaymentBps === 0) {
    return splitCents(totalCents, parts);
  }
  const down = applyBpsHalfUp(totalCents, downPaymentBps);
  return [down, ...splitCents(totalCents - down, parts - 1)];
}

/**
 * Centavos → valor do CSV do contador (H.9): vírgula decimal, sem "R$" e sem ponto de milhar,
 * sempre com duas casas ("1500,00", "0,05", "-120,00"). Aceita negativo (saída de caixa, saldo
 * inicial no vermelho); recusa o que não é inteiro seguro.
 */
export function formatCentsCsv(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new InvalidCentsError(cents);
  }
  const absolute = Math.abs(cents);
  const reais = Math.trunc(absolute / 100);
  const text = `${reais},${String(absolute - reais * 100).padStart(2, '0')}`;
  return cents < 0 ? `-${text}` : text;
}
