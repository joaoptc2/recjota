import type { DocumentSequenceScope } from '../enums/document-sequence-scope';
import { AGENCY_TIMEZONE, localDateIn } from './agency-time';

/**
 * Formato da numeração anual dos documentos (ESPEC-FASES-2-4, A.8; passo C0). Código puro.
 *
 * O número em si vem de `nextDocumentNumber` (`src/server/lib/document-sequences.ts`, sobre a
 * tabela `document_sequences`): um por escopo e ano da agência, sem buraco. Aqui ficam só o
 * texto ("2026/112") e a data do cabeçalho do documento ("14 SET 2026").
 */

/** Dígitos mínimos do sequencial por escopo: orçamento 2026/112, contrato 2026/045, cobrança 2026/0123. */
export const DOCUMENT_NUMBER_PADDING: Readonly<Record<DocumentSequenceScope, number>> =
  Object.freeze({ quote: 3, contract: 3, receivable: 4 });

/** Meses do cabeçalho do documento, em caixa alta (o modelo da marca usa "14 SET 2026"). */
export const DOCUMENT_MONTHS = Object.freeze([
  'JAN',
  'FEV',
  'MAR',
  'ABR',
  'MAI',
  'JUN',
  'JUL',
  'AGO',
  'SET',
  'OUT',
  'NOV',
  'DEZ',
] as const);

function assertYear(year: number): void {
  if (!Number.isInteger(year) || year < 2000 || year > 9999) {
    throw new RangeError(`"${year}" não é um ano de documento válido.`);
  }
}

/**
 * "2026/112" (orçamento e contrato, 3 dígitos), "2026/0123" (cobrança, 4 dígitos). Sequencial
 * maior que o preenchimento sai inteiro ("2026/1000").
 */
export function formatDocumentNumber(
  scope: DocumentSequenceScope,
  year: number,
  seq: number,
): string {
  assertYear(year);
  if (!Number.isSafeInteger(seq) || seq < 1) {
    throw new RangeError(`"${seq}" não é um sequencial de documento válido.`);
  }
  return `${year}/${String(seq).padStart(DOCUMENT_NUMBER_PADDING[scope], '0')}`;
}

/**
 * Número digitado na busca ("2026/112", "2026/0112", "2026 / 112") → `{ year, seq }`; qualquer
 * outra coisa → `null`.
 */
export function parseDocumentNumber(text: string | null | undefined): {
  year: number;
  seq: number;
} | null {
  const match = /^(\d{4})\s*\/\s*(\d{1,9})$/.exec((text ?? '').trim());
  if (match === null) {
    return null;
  }
  const year = Number(match[1]);
  const seq = Number(match[2]);
  if (year < 2000 || seq < 1) {
    return null;
  }
  return { year, seq };
}

/**
 * Data do cabeçalho do documento: "14 SET 2026" (dia com 2 dígitos, mês em caixa alta). Recebe a
 * data de calendário `AAAA-MM-DD` (como `issued_on`) ou um instante, lido no fuso da agência.
 */
export function documentHeaderDate(date: string | Date): string {
  const text = typeof date === 'string' ? date : localDateIn(date, AGENCY_TIMEZONE);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match === null) {
    throw new RangeError(`"${text}" não é uma data AAAA-MM-DD.`);
  }
  const month = DOCUMENT_MONTHS[Number(match[2]) - 1];
  if (month === undefined) {
    throw new RangeError(`"${text}" não é uma data AAAA-MM-DD.`);
  }
  return `${match[3]} ${month} ${match[1]}`;
}
