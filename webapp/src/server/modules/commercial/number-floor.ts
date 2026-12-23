import 'server-only';
import { and, eq, max, sql } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { contracts, documentSequences, quotes } from '@/server/db/schema';
import type { NumberedScope, SequenceState } from '@/shared/rules/commercial/next-number';

/**
 * Leitura e piso da numeração anual para o "Próximo número" de Configurações → Comercial
 * (ESPEC-FASES-2-4, A.8 e G.2.1). O piso tem a semântica de `setSequenceFloor` do passo C2
 * (`last_value = greatest(last_value, next − 1)`): o número nunca volta. Quando o
 * `src/server/lib/document-sequences.ts` do C2 estiver na árvore, estas duas funções passam a
 * chamar `setSequenceFloor`/`readSequences` de lá (nota `docs/_notas/c4c10a.md`).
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

/** `last_value = greatest(last_value, next − 1)` (cria a linha do ano se faltar). */
export async function raiseSequenceFloor(
  tx: DbOrTx,
  scope: NumberedScope,
  year: number,
  next: number,
): Promise<void> {
  await tx
    .insert(documentSequences)
    .values({ scope, year, lastValue: next - 1 })
    .onConflictDoUpdate({
      target: [documentSequences.scope, documentSequences.year],
      set: {
        lastValue: sql`greatest(${documentSequences.lastValue}, excluded.last_value)`,
        updatedAt: sql`now()`,
      },
    });
}
