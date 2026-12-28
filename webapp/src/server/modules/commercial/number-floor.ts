import 'server-only';
import { and, eq, max } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { contracts, documentSequences, quotes } from '@/server/db/schema';
import type { NumberedScope, SequenceState } from '@/shared/rules/commercial/next-number';

/**
 * Leitura da numeração anual para o "Próximo número" de Configurações → Comercial
 * (ESPEC-FASES-2-4, A.8 e G.2.1): o maior número já gravado num documento do ano e o contador da
 * sequência. O piso (o número nunca volta) é o `setSequenceFloor` de
 * `src/server/lib/document-sequences.ts` (C2); esta leitura fica aqui porque olha as tabelas do
 * comercial (`quotes`, `contracts`), que a numeração compartilhada não conhece.
 */

const TABLE_OF = { quote: quotes, contract: contracts } as const;

/** Maior número já gravado no ano e o contador da sequência (sem trava). */
export async function readSequenceState(
  db: DbOrTx,
  scope: NumberedScope,
  year: number,
): Promise<SequenceState> {
  const table = TABLE_OF[scope];
  const [used] = await db
    .select({ value: max(table.numberSeq) })
    .from(table)
    .where(eq(table.numberYear, year));
  const [sequence] = await db
    .select({ lastValue: documentSequences.lastValue })
    .from(documentSequences)
    .where(and(eq(documentSequences.scope, scope), eq(documentSequences.year, year)))
    .limit(1);
  return {
    highestUsed: used?.value ?? null,
    lastValue: sequence?.lastValue ?? null,
  };
}
