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

/** O sinal: `downPaymentBps` (pontos-base; 10.000 = 100%) do total, meio para cima, em `BigInt`. */
function downPaymentPart(totalCents: number, downPaymentBps: number): number {
  const scaled = BigInt(totalCents) * BigInt(downPaymentBps);
  return Number((scaled * 2n + 10_000n) / 20_000n);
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
  const down = downPaymentPart(totalCents, downPaymentBps);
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
