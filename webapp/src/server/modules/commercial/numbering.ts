import 'server-only';
import type { DbOrTx, Transaction } from '@/server/db/client';
import {
  type DocumentNumber,
  nextDocumentNumber,
  peekNextDocumentNumber,
} from '@/server/lib/document-sequences';
import { DocumentSequenceScope } from '@/shared/enums';
import { formatDocumentNumber } from '@/shared/rules/document-number';

/**
 * Número do orçamento e do contrato (ESPEC-FASES-2-4, G.5.1; passo C2), sobre a numeração
 * compartilhada (`src/server/lib/document-sequences.ts`). Sai no 1º envio (a revisão mantém o
 * número com "vN", decisão C-D2); dois envios ao mesmo tempo saem com N e N + 1; um envio que falha
 * depois de numerar devolve o número no rollback. Quem envia chama `allocateDocumentNumber` como a
 * **última escrita** da transação, sem I/O externo depois.
 */

export type CommercialDocumentKind =
  | typeof DocumentSequenceScope.Quote
  | typeof DocumentSequenceScope.Contract;

export interface AllocatedDocumentNumber extends DocumentNumber {
  /** "2026/113". */
  number: string;
}

function assertKind(kind: CommercialDocumentKind): void {
  if (kind !== DocumentSequenceScope.Quote && kind !== DocumentSequenceScope.Contract) {
    throw new RangeError(`Documento comercial sem numeração: "${String(kind)}".`);
  }
}

/** Entrega o próximo número do orçamento ou do contrato no ano da agência. */
export async function allocateDocumentNumber(
  tx: Transaction,
  kind: CommercialDocumentKind,
  options: { at?: Date } = {},
): Promise<AllocatedDocumentNumber> {
  assertKind(kind);
  const allocated = await nextDocumentNumber(tx, kind, options);
  return { ...allocated, number: formatDocumentNumber(kind, allocated.year, allocated.seq) };
}

/** O número que o próximo envio receberia agora (a prévia do aviso de envio; não reserva nada). */
export async function previewDocumentNumber(
  db: DbOrTx,
  kind: CommercialDocumentKind,
): Promise<AllocatedDocumentNumber> {
  assertKind(kind);
  const next = await peekNextDocumentNumber(db, kind);
  return { ...next, number: formatDocumentNumber(kind, next.year, next.seq) };
}

/** "2026/113" de um documento já numerado, ou `null` (rascunho nunca enviado). */
export function documentNumberOf(
  kind: CommercialDocumentKind,
  row: { numberYear: number | null; numberSeq: number | null },
): string | null {
  if (row.numberYear === null || row.numberSeq === null) {
    return null;
  }
  return formatDocumentNumber(kind, row.numberYear, row.numberSeq);
}
