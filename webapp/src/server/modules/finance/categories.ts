import 'server-only';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { financeCategoryPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, withTransaction } from '@/server/db/client';
import { financeCategories } from '@/server/db/schema';
import { DomainError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { FinanceEventEntity, FinanceEventType } from '@/shared/enums';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import {
  financeCategoryArchiveSchema,
  financeCategoryCreateSchema,
  financeCategoryRenameSchema,
} from '@/shared/schemas/finance';
import { financeActor, recordFinanceEvent } from './events';
import { type FinanceCategoryRow, findCategoryByUlid } from './records';
import { isUniqueViolation } from './shared';

export { ensureFinanceDefaults } from './defaults';

/**
 * Categorias (ESPEC-FASES-2-4, H.2.1, H.3.2 e H.5; passo F4-3): criar, renomear e arquivar.
 * Autoriza `financeCategoryPolicy` (`finance.manage`: owner e admin). O nome é único por tipo, sem
 * diferença de maiúsculas (`finance_categories_kind_name_unique`, conferido antes e também pela
 * violação do índice, numa corrida). A categoria de sistema (os modelos de `ensureFinanceDefaults`)
 * só renomeia: arquivar responde 422 com o texto da tela. Arquivar não apaga: os títulos que já a
 * usam continuam iguais (`restrict`). Cada mudança grava `finance_events`.
 */

const NAME_UNIQUE = 'finance_categories_kind_name_unique';

async function assertNameFree(
  db: DbOrTx,
  kind: FinanceCategoryRow['kind'],
  name: string,
  exceptId?: number,
): Promise<void> {
  const [taken] = await db
    .select({ id: financeCategories.id })
    .from(financeCategories)
    .where(
      and(
        eq(financeCategories.kind, kind),
        sql`lower(${financeCategories.name}) = lower(${name})`,
        exceptId === undefined ? undefined : ne(financeCategories.id, exceptId),
      ),
    )
    .limit(1);
  if (taken !== undefined) {
    throw ValidationError.field('name', FINANCE_CORE_MESSAGES.categoryNameTaken(name));
  }
}

async function withNameGuard<T>(name: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error, NAME_UNIQUE)) {
      throw ValidationError.field('name', FINANCE_CORE_MESSAGES.categoryNameTaken(name));
    }
    throw error;
  }
}

async function nextSortOrder(db: DbOrTx): Promise<number> {
  const result = await db.execute<{ next: number | string }>(
    sql`select coalesce(max(sort_order), 0) + 10 as next from finance_categories`,
  );
  return Number(result.rows[0]?.next ?? 10);
}

/** "Nova categoria". */
export async function createCategory(
  ctx: RequestContext,
  input: unknown,
): Promise<{ category: FinanceCategoryRow; message: string }> {
  assertCan(ctx, financeCategoryPolicy, 'create');
  const data = parseInput(financeCategoryCreateSchema, input);
  const category = await withNameGuard(data.name, () =>
    withTransaction(async (tx) => {
      await assertNameFree(tx, data.kind, data.name);
      const [created] = await tx
        .insert(financeCategories)
        .values({ name: data.name, kind: data.kind, sortOrder: await nextSortOrder(tx) })
        .returning();
      if (created === undefined) {
        throw new Error('Não foi possível gravar a categoria.');
      }
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Category,
        entityUlid: created.ulid,
        clientUlid: null,
        event: FinanceEventType.Created,
        actor: financeActor(ctx),
        after: { name: created.name, kind: created.kind },
      });
      return created;
    }),
  );
  return { category, message: FINANCE_CORE_MESSAGES.categorySaved };
}

/** Renomear (inclusive a de sistema). */
export async function renameCategory(
  ctx: RequestContext,
  input: unknown,
): Promise<{ category: FinanceCategoryRow; message: string }> {
  const data = parseInput(financeCategoryRenameSchema, input);
  const found = await findCategoryByUlid(data.categoryUlid);
  assertCan(ctx, financeCategoryPolicy, 'update', found);
  const category = await withNameGuard(data.name, () =>
    withTransaction(async (tx) => {
      const before = await findCategoryByUlid(data.categoryUlid, tx, { forUpdate: true });
      if (before.name === data.name) {
        return before;
      }
      await assertNameFree(tx, before.kind, data.name, before.id);
      const [after] = await tx
        .update(financeCategories)
        .set({ name: data.name })
        .where(eq(financeCategories.id, before.id))
        .returning();
      if (after === undefined) {
        throw new Error('Não foi possível gravar a categoria.');
      }
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Category,
        entityUlid: after.ulid,
        clientUlid: null,
        event: FinanceEventType.Updated,
        actor: financeActor(ctx),
        before: { name: before.name },
        after: { name: after.name },
      });
      return after;
    }),
  );
  return { category, message: FINANCE_CORE_MESSAGES.categorySaved };
}

/** "Arquivar" (não vale para a de sistema). */
export async function archiveCategory(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const data = parseInput(financeCategoryArchiveSchema, input);
  const found = await findCategoryByUlid(data.categoryUlid);
  assertCan(ctx, financeCategoryPolicy, 'update', found);
  if (found.systemKey !== null) {
    throw new DomainError(FINANCE_MESSAGES.systemCategoryOnlyRename, {
      code: 'system_category',
      status: 422,
    });
  }
  assertCan(ctx, financeCategoryPolicy, 'archive', found);
  await withTransaction(async (tx) => {
    const before = await findCategoryByUlid(data.categoryUlid, tx, { forUpdate: true });
    if (before.archivedAt !== null) {
      return;
    }
    await tx
      .update(financeCategories)
      .set({ archivedAt: sql`now()` })
      .where(eq(financeCategories.id, before.id));
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Category,
      entityUlid: before.ulid,
      clientUlid: null,
      event: FinanceEventType.Updated,
      actor: financeActor(ctx),
      before: { archived: false },
      after: { archived: true },
    });
  });
  return { message: FINANCE_CORE_MESSAGES.categoryArchivedDone };
}
