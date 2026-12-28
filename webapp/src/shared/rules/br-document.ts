import type { BrDocumentKind } from '../enums/br-document-kind';

/**
 * CPF e CNPJ (ESPEC-FASES-2-4, A.0 item 17; passo C0). Código puro, compartilhado pelo comercial
 * (Fase 3) e pelo financeiro (Fase 4).
 *
 * - **CPF:** 11 dígitos; os dois últimos conferem pelo módulo 11 (pesos 10..2 e 11..2).
 * - **CNPJ:** 14 posições. Desde a IN RFB 2.229/2024, as 12 primeiras (raiz de 8 e ordem de 4)
 *   podem ter letras maiúsculas de A a Z; os 2 dígitos verificadores continuam numéricos. O
 *   cálculo é o mesmo módulo 11 de sempre (pesos 5,4,3,2,9,8,7,6,5,4,3,2 e 6,5,4,3,2,9,8,7,6,5,4,3,2),
 *   com o valor de cada caractere = código ASCII − 48 (dígitos valem 0 a 9; "A" vale 17, "B" 18 …
 *   "Z" 42). Para o CNPJ só de números o resultado é idêntico ao da regra antiga. Exemplo oficial
 *   da Receita: `12.ABC.345/01DE-35`.
 * - Resto 0 ou 1 → dígito 0; senão 11 − resto. Sequências de um caractere só ("111.111.111-11",
 *   "00.000.000/0000-00") passam no cálculo mas não existem: são recusadas.
 *
 * O documento é guardado normalizado (só os 11 ou 14 caracteres, letras em maiúsculas) e
 * formatado na apresentação. A máscara para listas (`***.456.789-**`) está em `evidence.ts`.
 */

export const BR_DOCUMENT_MESSAGES = Object.freeze({
  invalid: 'Este CPF ou CNPJ não é válido. Confira os números e tente de novo.',
  invalidCpf: 'Este CPF não é válido. Confira os números e tente de novo.',
  invalidCnpj: 'Este CNPJ não é válido. Confira os números e as letras e tente de novo.',
  empty: 'Informe o CPF ou o CNPJ.',
  /**
   * Campos com CNPJ primeiro (ESPEC-FASE-5, D-D1 e D.5: cadastro do cliente). As páginas públicas
   * (aceite, assinatura) continuam com `invalid`.
   */
  invalidCnpjOrCpf:
    'Este CNPJ ou CPF não é válido. Confira os números (e as letras, no CNPJ novo) e tente de novo.',
  /** Tamanho que não é de CNPJ (14) nem de CPF (11), contado depois de tirar a pontuação. */
  wrongLength: (typed: number) =>
    `O CNPJ tem 14 caracteres e o CPF tem 11. Você digitou ${typed}. Confira e tente de novo.`,
});

const CPF_LENGTH = 11;
const CNPJ_LENGTH = 14;
const CPF_SHAPE = /^\d{11}$/;
/** 12 posições alfanuméricas (A–Z e 0–9) + 2 dígitos verificadores numéricos. */
const CNPJ_SHAPE = /^[0-9A-Z]{12}\d{2}$/;

const CNPJ_WEIGHTS_1 = Object.freeze([5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
const CNPJ_WEIGHTS_2 = Object.freeze([6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);

/**
 * Tira a pontuação que se costuma digitar ou colar (ponto, barra, hífen, espaços, inclusive o
 * não separável) e passa as letras para maiúsculas. Não valida.
 */
export function normalizeBrDocument(text: string | null | undefined): string {
  return (text ?? '').replace(/[\s.\-/\u00a0]/g, '').toUpperCase();
}

/** Valor de um caractere no cálculo do dígito: código ASCII − 48 ("0" = 0 … "9" = 9, "A" = 17). */
function charValue(char: string): number {
  return char.charCodeAt(0) - 48;
}

/** Dígito verificador pelo módulo 11 com os pesos dados (resto 0 ou 1 → 0). */
function mod11Digit(body: string, weights: readonly number[]): number {
  let sum = 0;
  for (let index = 0; index < weights.length; index++) {
    sum += charValue(body[index] as string) * (weights[index] as number);
  }
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

function allSameChar(value: string): boolean {
  return [...value].every((char) => char === value[0]);
}

/** Os dois dígitos verificadores do CPF a partir dos 9 primeiros dígitos. */
export function cpfCheckDigits(first9: string): string {
  const d1 = mod11Digit(first9, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = mod11Digit(`${first9}${d1}`, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  return `${d1}${d2}`;
}

/**
 * Os dois dígitos verificadores do CNPJ (numérico ou alfanumérico) a partir das 12 primeiras
 * posições, já normalizadas (maiúsculas).
 */
export function cnpjCheckDigits(first12: string): string {
  const d1 = mod11Digit(first12, CNPJ_WEIGHTS_1);
  const d2 = mod11Digit(`${first12}${d1}`, CNPJ_WEIGHTS_2);
  return `${d1}${d2}`;
}

/** CPF válido (aceita com ou sem pontuação). */
export function isValidCpf(text: string | null | undefined): boolean {
  const value = normalizeBrDocument(text);
  if (!CPF_SHAPE.test(value) || allSameChar(value)) {
    return false;
  }
  return cpfCheckDigits(value.slice(0, 9)) === value.slice(9);
}

/** CNPJ válido, numérico ou alfanumérico (aceita com ou sem pontuação, letras em qualquer caixa). */
export function isValidCnpj(text: string | null | undefined): boolean {
  const value = normalizeBrDocument(text);
  if (!CNPJ_SHAPE.test(value) || allSameChar(value)) {
    return false;
  }
  return cnpjCheckDigits(value.slice(0, 12)) === value.slice(12);
}

/** Tipo pelo tamanho do documento normalizado (11 = CPF, 14 = CNPJ); outro tamanho = `null`. */
export function brDocumentKindOf(text: string | null | undefined): BrDocumentKind | null {
  const length = normalizeBrDocument(text).length;
  return length === CPF_LENGTH ? 'cpf' : length === CNPJ_LENGTH ? 'cnpj' : null;
}

/** "123.456.789-09" a partir dos 11 dígitos. */
export function formatCpf(value: string): string {
  const v = normalizeBrDocument(value);
  return `${v.slice(0, 3)}.${v.slice(3, 6)}.${v.slice(6, 9)}-${v.slice(9, 11)}`;
}

/** "12.ABC.345/01DE-35" a partir das 14 posições. */
export function formatCnpj(value: string): string {
  const v = normalizeBrDocument(value);
  return `${v.slice(0, 2)}.${v.slice(2, 5)}.${v.slice(5, 8)}/${v.slice(8, 12)}-${v.slice(12, 14)}`;
}

/** Formata pelo tamanho; documento de outro tamanho volta como veio (normalizado). */
export function formatBrDocument(value: string | null | undefined): string {
  const kind = brDocumentKindOf(value);
  const normalized = normalizeBrDocument(value);
  return kind === 'cpf'
    ? formatCpf(normalized)
    : kind === 'cnpj'
      ? formatCnpj(normalized)
      : normalized;
}

export type BrDocumentParseResult =
  | { ok: true; kind: BrDocumentKind; value: string; formatted: string }
  | { ok: false; message: string };

/**
 * Documento digitado → `{ kind, value (normalizado), formatted }`, ou a mensagem que diz o que
 * fazer. `expected` restringe o tipo (o contratante PF só aceita CPF; a contratada só CNPJ).
 */
export function parseBrDocument(
  text: string | null | undefined,
  expected?: BrDocumentKind,
): BrDocumentParseResult {
  const value = normalizeBrDocument(text);
  if (value === '') {
    return { ok: false, message: BR_DOCUMENT_MESSAGES.empty };
  }
  const kind = brDocumentKindOf(value);
  const invalidMessage =
    expected === 'cpf'
      ? BR_DOCUMENT_MESSAGES.invalidCpf
      : expected === 'cnpj'
        ? BR_DOCUMENT_MESSAGES.invalidCnpj
        : BR_DOCUMENT_MESSAGES.invalid;
  if (kind === null || (expected !== undefined && kind !== expected)) {
    return { ok: false, message: invalidMessage };
  }
  const valid = kind === 'cpf' ? isValidCpf(value) : isValidCnpj(value);
  if (!valid) {
    return { ok: false, message: invalidMessage };
  }
  return {
    ok: true,
    kind,
    value,
    formatted: kind === 'cpf' ? formatCpf(value) : formatCnpj(value),
  };
}

/** O que o campo de documento aceita: os dois (CNPJ primeiro) ou um tipo só. */
export type BrDocumentAccepts = 'any' | BrDocumentKind;

/** Exemplo do campo (ESPEC-FASE-5, D-D2): o do CNPJ onde ele é aceito; o do CPF no campo só de CPF. */
export function brDocumentPlaceholder(accepts: BrDocumentAccepts): string {
  return accepts === 'cpf' ? '000.000.000-00' : '00.000.000/0000-00';
}

/**
 * O texto do campo ao sair dele (ESPEC-FASE-5, D-D2: máscara no `blur`, não durante a digitação):
 * documento válido para o campo sai formatado ("12.345.678/0001-95", letras em maiúsculas); o resto
 * (vazio, incompleto, dígito errado, de outro tipo) fica como a pessoa escreveu, para o servidor
 * dizer o que falta.
 */
export function formatBrDocumentOnBlur(text: string, accepts: BrDocumentAccepts = 'any'): string {
  if (normalizeBrDocument(text) === '') {
    return text;
  }
  const parsed = parseBrDocument(text, accepts === 'any' ? undefined : accepts);
  return parsed.ok ? parsed.formatted : text;
}

/**
 * CNPJ ou CPF digitado num campo que aceita os dois com o CNPJ primeiro (ESPEC-FASE-5, D-D3: o
 * cadastro do cliente). Mesmo resultado de `parseBrDocument`, com as mensagens da D.5: tamanho
 * errado diz quantos caracteres a pessoa digitou (`wrongLength`, contado sem a pontuação); tamanho
 * certo e dígito errado (ou letra fora do lugar) dá `invalidCnpjOrCpf`. Nenhuma mensagem repete o
 * valor digitado. Vazio (ou só pontuação) dá `empty`: quem aceita vazio confere antes.
 */
export function parseCnpjOrCpf(text: string | null | undefined): BrDocumentParseResult {
  const value = normalizeBrDocument(text);
  if (value === '') {
    return { ok: false, message: BR_DOCUMENT_MESSAGES.empty };
  }
  const typed = [...value].length;
  if (typed !== CPF_LENGTH && typed !== CNPJ_LENGTH) {
    return { ok: false, message: BR_DOCUMENT_MESSAGES.wrongLength(typed) };
  }
  const parsed = parseBrDocument(value);
  return parsed.ok ? parsed : { ok: false, message: BR_DOCUMENT_MESSAGES.invalidCnpjOrCpf };
}

/** Os dois são o mesmo documento (compara normalizados; vazio nunca é igual). */
export function sameBrDocument(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const left = normalizeBrDocument(a);
  return left !== '' && left === normalizeBrDocument(b);
}
