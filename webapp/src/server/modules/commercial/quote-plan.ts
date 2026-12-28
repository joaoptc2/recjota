import 'server-only';
import { asc, eq } from 'drizzle-orm';
import type { getDb, Transaction } from '@/server/db/client';
import { quoteInstallments } from '@/server/db/schema';
import { installmentDueText } from './documents/parts';

/**
 * O plano de pagamento de uma versão como a tela do cliente mostra (G.2.5, item 1: "Total em
 * destaque; plano"): rótulo, valor e o vencimento em texto ("no aceite", "15 dias após o aceite",
 * "em 10/10/2026", "na entrega final"), na ordem das parcelas. O mesmo texto do documento.
 */
export interface QuotePlanLine {
  label: string;
  amountCents: number;
  due: string;
}

export async function quotePlanOf(
  db: ReturnType<typeof getDb> | Transaction,
  versionId: number,
): Promise<QuotePlanLine[]> {
  const rows = await db
    .select()
    .from(quoteInstallments)
    .where(eq(quoteInstallments.quoteVersionId, versionId))
    .orderBy(asc(quoteInstallments.seq));
  return rows.map((row) => ({
    label: row.label,
    amountCents: row.amountCents,
    due: installmentDueText(row),
  }));
}
