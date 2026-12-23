import { FinanceCategoryKind } from '../enums/finance-category-kind';
import { FinanceDirection } from '../enums/finance-direction';
import { FinanceEntryStatus } from '../enums/finance-entry-status';
import { FinancePaymentMethod } from '../enums/finance-payment-method';
import { formatCalendarDate, isCalendarDate } from './finance';
import { buildCsv, type CsvCell, csvText } from './metrics';
import { formatCentsCsv } from './money';

/**
 * CSV para o contador (ESPEC-FASES-2-4, H.1 E10, H.7 e H.9; passo F4-7). Código puro: o servidor
 * lê o banco (`src/server/modules/finance/export.ts`) e monta as linhas aqui. Formato: BOM, `;`,
 * vírgula decimal (`1500,00`, `formatCentsCsv`), datas `DD/MM/AAAA`, competência `MM/AAAA`.
 *
 * **Sem fórmula executável:** toda célula de texto (descrição, cliente, fornecedor, categoria,
 * conta, observação, motivo, nota, código) passa por `csvText`, que põe um apóstrofo na frente do
 * que começa com `=`, `+`, `-` ou `@` (e as formas de largura total, tabulação ou quebra de linha);
 * números e datas são montados aqui e nunca começam assim (os valores saem sempre positivos, com a
 * coluna "Entrada ou saída" dizendo o sentido).
 */

export const FINANCE_CSV_MOVEMENTS_HEADER = Object.freeze([
  'Data',
  'Entrada ou saída',
  'Categoria',
  'Tipo da categoria',
  'Descrição',
  'Cliente ou fornecedor',
  'Código',
  'Conta',
  'Forma',
  'Principal',
  'Juros e multa',
  'Desconto',
  'Valor',
  'Competência',
  'Nota fiscal',
] as const);

export const FINANCE_CSV_ENTRIES_HEADER = Object.freeze([
  'Código',
  'A receber ou a pagar',
  'Situação',
  'Cliente ou fornecedor',
  'Categoria',
  'Tipo da categoria',
  'Descrição',
  'Rótulo do job',
  'Competência',
  'Vencimento',
  'Valor',
  'Recebido ou pago',
  'Saldo em aberto',
  'Pago em',
  'Nota fiscal',
  'Nota não exigida',
  'Cancelado em',
  'Motivo do cancelamento',
  'Observação',
] as const);

/** Um recebimento ou pagamento não estornado, como o servidor leu. */
export interface FinanceMovementCsvRow {
  paidOn: string;
  direction: FinanceDirection;
  categoryName: string;
  categoryKind: FinanceCategoryKind;
  description: string;
  /** Cliente (a receber), favorecido (a pagar) ou "Cliente excluído". */
  partyName: string | null;
  code: string | null;
  accountName: string;
  method: FinancePaymentMethod;
  principalCents: number;
  chargesCents: number;
  discountCents: number;
  cashCents: number;
  competence: string;
  invoiceNumber: string | null;
}

/** Um título (a receber ou a pagar), como o servidor leu. */
export interface FinanceEntryCsvRow {
  code: string | null;
  direction: FinanceDirection;
  status: FinanceEntryStatus;
  partyName: string | null;
  categoryName: string;
  categoryKind: FinanceCategoryKind;
  description: string;
  jobLabel: string | null;
  competence: string;
  dueOn: string;
  amountCents: number;
  paidCents: number;
  paidOn: string | null;
  invoiceNumber: string | null;
  invoiceWaivedReason: string | null;
  /** Dia (`AAAA-MM-DD`, calendário de Recife) do cancelamento. */
  canceledOn: string | null;
  cancelReason: string | null;
  notes: string | null;
}

/** "01/2027" a partir da competência (dia 1). */
export function competenceCsv(competence: string): string {
  return `${competence.slice(5, 7)}/${competence.slice(0, 4)}`;
}

function dateCsv(date: string | null): string | null {
  return date === null || !isCalendarDate(date) ? null : formatCalendarDate(date);
}

function text(value: string | null | undefined): string | null {
  return value === null || value === undefined || value === '' ? null : csvText(value);
}

/** "Entrada" (a receber) ou "Saída" (a pagar). */
export function movementSide(direction: FinanceDirection): string {
  return direction === FinanceDirection.Receivable ? 'Entrada' : 'Saída';
}

export function movementCsvCells(row: FinanceMovementCsvRow): CsvCell[] {
  return [
    dateCsv(row.paidOn),
    movementSide(row.direction),
    text(row.categoryName),
    FinanceCategoryKind.label(row.categoryKind),
    text(row.description),
    text(row.partyName),
    text(row.code),
    text(row.accountName),
    FinancePaymentMethod.label(row.method),
    formatCentsCsv(row.principalCents),
    formatCentsCsv(row.chargesCents),
    formatCentsCsv(row.discountCents),
    formatCentsCsv(row.cashCents),
    competenceCsv(row.competence),
    text(row.invoiceNumber),
  ];
}

export function entryCsvCells(row: FinanceEntryCsvRow): CsvCell[] {
  const balance =
    row.status === FinanceEntryStatus.Open ? Math.max(0, row.amountCents - row.paidCents) : 0;
  return [
    text(row.code),
    FinanceDirection.label(row.direction),
    FinanceEntryStatus.label(row.status),
    text(row.partyName),
    text(row.categoryName),
    FinanceCategoryKind.label(row.categoryKind),
    text(row.description),
    text(row.jobLabel),
    competenceCsv(row.competence),
    dateCsv(row.dueOn),
    formatCentsCsv(row.amountCents),
    formatCentsCsv(row.paidCents),
    formatCentsCsv(balance),
    dateCsv(row.paidOn),
    text(row.invoiceNumber),
    text(row.invoiceWaivedReason),
    dateCsv(row.canceledOn),
    text(row.cancelReason),
    text(row.notes),
  ];
}

/** O CSV dos movimentos (com BOM e cabeçalho; sem linhas, só o cabeçalho). */
export function movementsCsv(rows: readonly FinanceMovementCsvRow[]): string {
  return buildCsv([[...FINANCE_CSV_MOVEMENTS_HEADER], ...rows.map(movementCsvCells)]);
}

/** O CSV dos títulos (com BOM e cabeçalho; sem linhas, só o cabeçalho). */
export function entriesCsv(rows: readonly FinanceEntryCsvRow[]): string {
  return buildCsv([[...FINANCE_CSV_ENTRIES_HEADER], ...rows.map(entryCsvCells)]);
}

/** "financeiro-movimentos-2027-01-01-a-2027-01-31.csv". */
export function financeCsvFilename(
  kind: 'movimentos' | 'titulos',
  from: string,
  to: string,
): string {
  return `financeiro-${kind}-${from}-a-${to}.csv`;
}
