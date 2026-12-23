import 'server-only';
import { sql } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { financeCategories } from '@/server/db/schema';
import { FINANCE_DEFAULT_CATEGORIES } from '@/shared/rules/finance';

/**
 * Padrões do financeiro (ESPEC-FASES-2-4, H.3.2; passo F4-2, versão mínima que o F4-3 completa em
 * `categories.ts`): as categorias-modelo para foto, vídeo e social (`FINANCE_DEFAULT_CATEGORIES`).
 * Ficam em código, não na migration, porque o `resetDb` dos testes faz `TRUNCATE` de tudo: a
 * primeira abertura do financeiro e a fábrica de teste chamam esta função.
 *
 * Idempotente e segura em corrida: `INSERT … ON CONFLICT (system_key) WHERE system_key IS NOT NULL
 * DO NOTHING` (o índice único parcial de `finance_categories`). Categoria de sistema renomeada
 * continua sendo a mesma (o `system_key` não muda), então chamar de novo não a recria nem desfaz o
 * nome novo. Devolve quantas categorias foram criadas agora.
 */
export async function ensureFinanceDefaults(db: DbOrTx): Promise<number> {
  const created = await db
    .insert(financeCategories)
    .values(
      FINANCE_DEFAULT_CATEGORIES.map((category, index) => ({
        name: category.name,
        kind: category.kind,
        systemKey: category.systemKey,
        sortOrder: (index + 1) * 10,
      })),
    )
    .onConflictDoNothing({
      target: financeCategories.systemKey,
      where: sql`system_key is not null`,
    })
    .returning({ id: financeCategories.id });
  return created.length;
}
