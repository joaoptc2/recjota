import { asc, eq, isNotNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { financeCategories } from '@/server/db/schema';
import { ensureFinanceDefaults } from '@/server/modules/finance/defaults';
import { FINANCE_DEFAULT_CATEGORIES } from '@/shared/rules/finance';
import { resetDb } from '../../helpers/db';

/**
 * `ensureFinanceDefaults` na versão mínima do F4-2 (ESPEC-FASES-2-4, H.3.2): cria as categorias-
 * modelo uma vez, é idempotente, não desfaz o nome dado pela agência e aguenta duas chamadas ao
 * mesmo tempo (o `ON CONFLICT` do índice único parcial de `system_key`).
 */

async function systemCategories() {
  return getDb()
    .select({
      systemKey: financeCategories.systemKey,
      name: financeCategories.name,
      kind: financeCategories.kind,
      sortOrder: financeCategories.sortOrder,
    })
    .from(financeCategories)
    .where(isNotNull(financeCategories.systemKey))
    .orderBy(asc(financeCategories.sortOrder));
}

describe('ensureFinanceDefaults', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('cria as categorias-modelo (20, com Fotos extras) na ordem da lista, com tipo e nome', async () => {
    expect(await ensureFinanceDefaults(getDb())).toBe(FINANCE_DEFAULT_CATEGORIES.length);
    const rows = await systemCategories();
    expect(rows).toHaveLength(FINANCE_DEFAULT_CATEGORIES.length);
    expect(rows).toEqual(
      FINANCE_DEFAULT_CATEGORIES.map((category, index) => ({
        systemKey: category.systemKey,
        name: category.name,
        kind: category.kind,
        sortOrder: (index + 1) * 10,
      })),
    );
  });

  it('chamar de novo não cria nada e não desfaz o nome dado pela agência', async () => {
    await ensureFinanceDefaults(getDb());
    await getDb()
      .update(financeCategories)
      .set({ name: 'Ensaios fotográficos' })
      .where(eq(financeCategories.systemKey, 'producao_foto'));
    expect(await ensureFinanceDefaults(getDb())).toBe(0);
    const rows = await systemCategories();
    expect(rows).toHaveLength(FINANCE_DEFAULT_CATEGORIES.length);
    expect(rows.find((row) => row.systemKey === 'producao_foto')?.name).toBe(
      'Ensaios fotográficos',
    );
  });

  it('a categoria de sistema que faltar volta sozinha; as outras ficam como estão', async () => {
    await ensureFinanceDefaults(getDb());
    await getDb().delete(financeCategories).where(eq(financeCategories.systemKey, 'folha'));
    expect(await ensureFinanceDefaults(getDb())).toBe(1);
    expect(await systemCategories()).toHaveLength(FINANCE_DEFAULT_CATEGORIES.length);
  });

  it('duas chamadas ao mesmo tempo: uma cria, a outra não duplica nem falha', async () => {
    const created = await Promise.all([
      ensureFinanceDefaults(getDb()),
      ensureFinanceDefaults(getDb()),
    ]);
    expect(created.reduce((sum, n) => sum + n, 0)).toBe(FINANCE_DEFAULT_CATEGORIES.length);
    expect(await systemCategories()).toHaveLength(FINANCE_DEFAULT_CATEGORIES.length);
  });

  it('dentro de uma transação desfeita, nada fica', async () => {
    await getDb()
      .transaction(async (tx) => {
        expect(await ensureFinanceDefaults(tx)).toBe(FINANCE_DEFAULT_CATEGORIES.length);
        tx.rollback();
      })
      .catch(() => undefined);
    expect(await systemCategories()).toHaveLength(0);
  });
});
