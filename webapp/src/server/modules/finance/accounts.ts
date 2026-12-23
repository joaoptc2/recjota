import 'server-only';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { financeAccountPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, withTransaction } from '@/server/db/client';
import {
  type FinanceEventSnapshot,
  financeAccounts,
  financeEntries,
  financePayments,
} from '@/server/db/schema';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { FinanceEventEntity, FinanceEventType } from '@/shared/enums';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import {
  type FinanceAccountCreateData,
  financeAccountArchiveSchema,
  financeAccountCreateSchema,
  financeAccountUpdateSchema,
} from '@/shared/schemas/finance';
import { changedFields, financeActor, recordFinanceEvent } from './events';
import { type FinanceAccountRow, findAccountByUlid } from './records';
import { isUniqueViolation } from './shared';

/**
 * Contas (ESPEC-FASES-2-4, H.2.1 e H.5; passo F4-3): banco PJ, caixa e cartão. Autoriza
 * `financeAccountPolicy` (`finance.manage`: owner e admin). O nome é único entre as não arquivadas
 * (`finance_accounts_name_unique`). Edição com a versão lida (`lock_version`, 409). Conta com
 * movimento (recebimento/pagamento, ou título ligado a ela) não muda de tipo. Mudar o saldo inicial
 * grava o evento `opening_balance_changed`; arquivar some dos formulários e mantém o histórico (a
 * conta com recebimento nunca sai: `restrict`).
 */

const NAME_UNIQUE = 'finance_accounts_name_unique';

function columnsOf(data: FinanceAccountCreateData) {
  return {
    name: data.name,
    kind: data.kind,
    isBusiness: data.isBusiness,
    bankName: data.bankName,
    openingBalanceCents: data.openingBalance,
    openingBalanceOn: data.openingBalanceOn,
    cardClosingDay: data.cardClosingDay,
    cardDueDay: data.cardDueDay,
  };
}

/** O saldo inicial (evento próprio, `opening_balance_changed`). */
function balanceOf(account: FinanceAccountRow): FinanceEventSnapshot {
  return {
    openingBalanceCents:
      account.openingBalanceCents === null ? null : Number(account.openingBalanceCents),
    openingBalanceOn: account.openingBalanceOn,
  };
}

/** O resto da conta (evento "Editado"). */
function detailsOf(account: FinanceAccountRow): FinanceEventSnapshot {
  return {
    name: account.name,
    kind: account.kind,
    isBusiness: account.isBusiness,
    cardClosingDay: account.cardClosingDay,
    cardDueDay: account.cardDueDay,
  };
}

function snapshotOf(account: FinanceAccountRow): FinanceEventSnapshot {
  return { ...detailsOf(account), ...balanceOf(account) };
}

async function assertNameFree(db: DbOrTx, name: string, exceptId?: number): Promise<void> {
  const [taken] = await db
    .select({ id: financeAccounts.id })
    .from(financeAccounts)
    .where(
      and(
        sql`lower(${financeAccounts.name}) = lower(${name})`,
        isNull(financeAccounts.archivedAt),
        exceptId === undefined ? undefined : ne(financeAccounts.id, exceptId),
      ),
    )
    .limit(1);
  if (taken !== undefined) {
    throw ValidationError.field('name', FINANCE_CORE_MESSAGES.accountNameTaken(name));
  }
}

async function withNameGuard<T>(name: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error, NAME_UNIQUE)) {
      throw ValidationError.field('name', FINANCE_CORE_MESSAGES.accountNameTaken(name));
    }
    throw error;
  }
}

/** A conta já tem movimento (recebimento/pagamento ou título ligado)? */
async function hasMovement(db: DbOrTx, accountId: number): Promise<boolean> {
  const result = await db.execute<{ moved: boolean }>(sql`
    select exists(select 1 from ${financePayments} where ${financePayments.accountId} = ${accountId})
        or exists(select 1 from ${financeEntries} where ${financeEntries.accountId} = ${accountId})
      as moved
  `);
  return result.rows[0]?.moved === true;
}

async function nextSortOrder(db: DbOrTx): Promise<number> {
  const result = await db.execute<{ next: number | string }>(
    sql`select coalesce(max(sort_order), 0) + 10 as next from finance_accounts`,
  );
  return Number(result.rows[0]?.next ?? 10);
}

/** "Cadastrar conta" → "Salvar conta". */
export async function createAccount(
  ctx: RequestContext,
  input: unknown,
): Promise<{ account: FinanceAccountRow; message: string }> {
  assertCan(ctx, financeAccountPolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(financeAccountCreateSchema, input);
  const account = await withNameGuard(data.name, () =>
    withTransaction(async (tx) => {
      await assertNameFree(tx, data.name);
      const [created] = await tx
        .insert(financeAccounts)
        .values({ ...columnsOf(data), sortOrder: await nextSortOrder(tx), createdBy: actor.id })
        .returning();
      if (created === undefined) {
        throw new Error('Não foi possível gravar a conta.');
      }
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Account,
        entityUlid: created.ulid,
        clientUlid: null,
        event: FinanceEventType.Created,
        actor: financeActor(ctx),
        after: snapshotOf(created),
      });
      return created;
    }),
  );
  return { account, message: FINANCE_MESSAGES.accountSaved };
}

/** Editar a conta, com a versão lida. */
export async function updateAccount(
  ctx: RequestContext,
  input: unknown,
): Promise<{ account: FinanceAccountRow; message: string }> {
  const data = parseInput(financeAccountUpdateSchema, input);
  const found = await findAccountByUlid(data.accountUlid);
  assertCan(ctx, financeAccountPolicy, 'update', found);
  const account = await withNameGuard(data.name, () =>
    withTransaction(async (tx) => {
      const before = await findAccountByUlid(data.accountUlid, tx, { forUpdate: true });
      if (before.lockVersion !== data.lockVersion) {
        throw new ConflictError(FINANCE_CORE_MESSAGES.accountConflict);
      }
      if (before.archivedAt !== null) {
        throw new ConflictError(FINANCE_CORE_MESSAGES.accountArchived);
      }
      if (before.kind !== data.kind && (await hasMovement(tx, before.id))) {
        throw ValidationError.field('kind', FINANCE_CORE_MESSAGES.accountKindLocked);
      }
      await assertNameFree(tx, data.name, before.id);
      const [after] = await tx
        .update(financeAccounts)
        .set(columnsOf(data))
        .where(eq(financeAccounts.id, before.id))
        .returning();
      if (after === undefined) {
        throw new Error('Não foi possível gravar a conta.');
      }
      const balance = changedFields(balanceOf(before), balanceOf(after));
      if (balance !== null) {
        await recordFinanceEvent(tx, {
          entity: FinanceEventEntity.Account,
          entityUlid: after.ulid,
          clientUlid: null,
          event: FinanceEventType.OpeningBalanceChanged,
          actor: financeActor(ctx),
          before: balanceOf(before),
          after: balanceOf(after),
        });
      }
      const details = changedFields(detailsOf(before), detailsOf(after));
      if (details !== null) {
        await recordFinanceEvent(tx, {
          entity: FinanceEventEntity.Account,
          entityUlid: after.ulid,
          clientUlid: null,
          event: FinanceEventType.Updated,
          actor: financeActor(ctx),
          before: details.before,
          after: details.after,
        });
      }
      return after;
    }),
  );
  return { account, message: FINANCE_MESSAGES.accountSaved };
}

/** "Arquivar" a conta (some dos formulários; o histórico fica). */
export async function archiveAccount(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const data = parseInput(financeAccountArchiveSchema, input);
  const found = await findAccountByUlid(data.accountUlid);
  assertCan(ctx, financeAccountPolicy, 'archive', found);
  await withTransaction(async (tx) => {
    const before = await findAccountByUlid(data.accountUlid, tx, { forUpdate: true });
    if (before.archivedAt !== null) {
      return;
    }
    if (before.lockVersion !== data.lockVersion) {
      throw new ConflictError(FINANCE_CORE_MESSAGES.accountConflict);
    }
    await tx
      .update(financeAccounts)
      .set({ archivedAt: sql`now()` })
      .where(eq(financeAccounts.id, before.id));
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Account,
      entityUlid: before.ulid,
      clientUlid: null,
      event: FinanceEventType.Updated,
      actor: financeActor(ctx),
      before: { archived: false },
      after: { archived: true },
    });
  });
  return { message: FINANCE_CORE_MESSAGES.accountArchivedDone };
}

/** Conta usável num lançamento ou recebimento: existe e não está arquivada (422 no campo). */
export async function activeAccountForForm(
  db: DbOrTx,
  ulid: string,
  field = 'accountUlid',
): Promise<FinanceAccountRow> {
  let account: FinanceAccountRow;
  try {
    account = await findAccountByUlid(ulid, db);
  } catch {
    throw ValidationError.field(field, FINANCE_CORE_MESSAGES.accountNotFound);
  }
  if (account.archivedAt !== null) {
    throw ValidationError.field(field, FINANCE_CORE_MESSAGES.accountArchived);
  }
  return account;
}
