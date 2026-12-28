import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { financeCategories, financeClientProfiles } from '@/server/db/schema';
import { ConflictError, DomainError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import { archiveAccount, createAccount, updateAccount } from '@/server/modules/finance/accounts';
import {
  archiveCategory,
  createCategory,
  ensureFinanceDefaults,
  renameCategory,
} from '@/server/modules/finance/categories';
import { upsertClientFinanceProfile } from '@/server/modules/finance/profiles';
import { RoleName } from '@/shared/enums';
import { FINANCE_DEFAULT_CATEGORIES, FINANCE_MESSAGES } from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceEntry,
  createFinancePayment,
  financeCategory,
} from '../../helpers/finance';
import { eventsOf, expectRejects } from '../../helpers/finance-core';

/**
 * Contas, categorias e contato de cobrança (ESPEC-FASES-2-4, H.2.1, H.3.2 e H.5; passo F4-3).
 */

beforeEach(async () => {
  await resetDb();
});

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

function bankInput(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Itaú PJ',
    kind: 'bank',
    isBusiness: 'on',
    bankName: 'Itaú',
    openingBalance: '12.345,67',
    openingBalanceOn: '2026-12-01',
    ...overrides,
  };
}

describe('contas', () => {
  it('cadastra a conta com o saldo e a data, com o texto da tela e o evento', async () => {
    const ctx = await owner();
    const { account, message } = await createAccount(ctx, bankInput());
    expect(message).toBe(FINANCE_MESSAGES.accountSaved);
    expect(account).toMatchObject({
      name: 'Itaú PJ',
      kind: 'bank',
      isBusiness: true,
      openingBalanceCents: 1_234_567,
      openingBalanceOn: '2026-12-01',
      cardClosingDay: null,
    });
    expect((await eventsOf(account.ulid)).map((event) => event.event)).toEqual(['created']);
  });

  it('saldo negativo vale; saldo sem data não; cartão exige os dias e não tem saldo', async () => {
    const ctx = await owner();
    const negative = await createAccount(
      ctx,
      bankInput({ name: 'Caixa', kind: 'cash', openingBalance: '-350,00' }),
    );
    expect(negative.account.openingBalanceCents).toBe(-35_000);

    const pair = await expectRejects(
      createAccount(ctx, bankInput({ name: 'Outra', openingBalanceOn: '' })),
      ValidationError,
    );
    expect(pair.fieldErrors.openingBalance).toEqual([FINANCE_MESSAGES.openingBalancePair]);

    const card = await expectRejects(
      createAccount(ctx, { name: 'Nubank', kind: 'card' }),
      ValidationError,
    );
    expect(card.fieldErrors.cardClosingDay).toEqual([FINANCE_MESSAGES.cardDaysRequired]);

    const ok = await createAccount(ctx, {
      ...bankInput({ name: 'Nubank', kind: 'card' }),
      cardClosingDay: '3',
      cardDueDay: '10',
    });
    expect(ok.account).toMatchObject({
      kind: 'card',
      cardClosingDay: 3,
      cardDueDay: 10,
      openingBalanceCents: null,
      openingBalanceOn: null,
    });
  });

  it('nome repetido entre as ativas é recusado; arquivada libera o nome', async () => {
    const ctx = await owner();
    const first = await createAccount(ctx, bankInput());
    const error = await expectRejects(
      createAccount(ctx, bankInput({ name: 'itaú pj' })),
      ValidationError,
    );
    expect(error.fieldErrors.name).toEqual([FINANCE_CORE_MESSAGES.accountNameTaken('itaú pj')]);
    await archiveAccount(ctx, {
      accountUlid: first.account.ulid,
      lockVersion: String(first.account.lockVersion),
    });
    const again = await createAccount(ctx, bankInput());
    expect(again.account.name).toBe('Itaú PJ');
  });

  it('editar com a versão lida; saldo inicial mudado grava evento próprio; versão velha → 409', async () => {
    const ctx = await owner();
    const { account } = await createAccount(ctx, bankInput());
    const { account: after } = await updateAccount(ctx, {
      ...bankInput({ openingBalance: '10.000,00', name: 'Itaú PJ principal' }),
      accountUlid: account.ulid,
      lockVersion: String(account.lockVersion),
    });
    expect(after.openingBalanceCents).toBe(1_000_000);
    expect(after.lockVersion).toBe(account.lockVersion + 1);
    const events = await eventsOf(account.ulid);
    expect(events.map((event) => event.event)).toEqual([
      'created',
      'opening_balance_changed',
      'updated',
    ]);
    expect(events[1]?.before).toEqual({
      openingBalanceCents: 1_234_567,
      openingBalanceOn: '2026-12-01',
    });
    expect(events[1]?.after).toEqual({
      openingBalanceCents: 1_000_000,
      openingBalanceOn: '2026-12-01',
    });

    await expectRejects(
      updateAccount(ctx, {
        ...bankInput(),
        accountUlid: account.ulid,
        lockVersion: String(account.lockVersion),
      }),
      ConflictError,
    );
  });

  it('conta com movimento não muda de tipo', async () => {
    const ctx = await owner();
    const account = await createFinanceAccount({
      name: 'Bradesco',
      openingBalanceCents: 0,
      openingBalanceOn: '2026-12-01',
    });
    const entry = await createFinanceEntry();
    await createFinancePayment({ entry, account });
    const error = await expectRejects(
      updateAccount(ctx, {
        ...bankInput({ name: 'Bradesco', kind: 'cash' }),
        accountUlid: account.ulid,
        lockVersion: String(account.lockVersion),
      }),
      ValidationError,
    );
    expect(error.fieldErrors.kind).toEqual([FINANCE_CORE_MESSAGES.accountKindLocked]);
  });

  it('gestor não vê nem cria conta (403)', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    await expectRejects(createAccount(await contextFor(gestor), bankInput()), ForbiddenError);
  });
});

describe('categorias', () => {
  it('cria, recusa nome repetido do mesmo tipo e aceita o mesmo nome em outro tipo', async () => {
    const ctx = await owner();
    const { category } = await createCategory(ctx, { name: 'Drone', kind: 'expense' });
    expect(category).toMatchObject({ name: 'Drone', kind: 'expense', systemKey: null });
    const error = await expectRejects(
      createCategory(ctx, { name: 'drone', kind: 'expense' }),
      ValidationError,
    );
    expect(error.fieldErrors.name).toEqual([FINANCE_CORE_MESSAGES.categoryNameTaken('drone')]);
    const income = await createCategory(ctx, { name: 'Drone', kind: 'income' });
    expect(income.category.kind).toBe('income');
  });

  it('a de sistema só renomeia (arquivar responde 422); a própria arquiva', async () => {
    const ctx = await owner();
    const freelancer = await financeCategory('freelancer');
    const renamed = await renameCategory(ctx, { categoryUlid: freelancer.ulid, name: 'Freelas' });
    expect(renamed.category.name).toBe('Freelas');
    expect(renamed.category.systemKey).toBe('freelancer');
    const error = await expectRejects(
      archiveCategory(ctx, { categoryUlid: freelancer.ulid }),
      DomainError,
    );
    expect(error.status).toBe(422);
    expect(error.message).toBe(FINANCE_MESSAGES.systemCategoryOnlyRename);

    const { category } = await createCategory(ctx, { name: 'Drone', kind: 'expense' });
    const result = await archiveCategory(ctx, { categoryUlid: category.ulid });
    expect(result.message).toBe(FINANCE_CORE_MESSAGES.categoryArchivedDone);
    const [row] = await getDb()
      .select()
      .from(financeCategories)
      .where(eq(financeCategories.id, category.id));
    expect(row?.archivedAt).not.toBeNull();
    expect((await eventsOf(freelancer.ulid)).map((event) => event.event)).toEqual(['updated']);
  });

  it('ensureFinanceDefaults pula o modelo cujo nome a agência já usa (sem 23505)', async () => {
    await getDb().insert(financeCategories).values({ name: 'Freelancer', kind: 'expense' });
    const created = await ensureFinanceDefaults(getDb());
    expect(created).toBe(FINANCE_DEFAULT_CATEGORIES.length - 1);
    expect(await ensureFinanceDefaults(getDb())).toBe(0);
    const rows = await getDb().select().from(financeCategories);
    expect(rows.filter((row) => row.name === 'Freelancer')).toHaveLength(1);
  });

  it('gestor não cria categoria (403)', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    await expectRejects(
      createCategory(await contextFor(gestor), { name: 'X', kind: 'expense' }),
      ForbiddenError,
    );
  });
});

describe('contato de cobrança', () => {
  it('cria e atualiza a linha do cliente; o histórico não leva e-mail nem telefone', async () => {
    const ctx = await owner();
    const client = await createClient();
    const first = await upsertClientFinanceProfile(ctx, {
      clientUlid: client.ulid,
      contactName: 'Marta Lima',
      contactEmail: 'Financeiro@Padaria.com.br',
      contactPhone: '(81) 99999-0000',
      remindersEnabled: 'on',
      receiptEmailEnabled: 'on',
    });
    expect(first.message).toBe(FINANCE_CORE_MESSAGES.profileSaved);
    expect(first.profile).toMatchObject({
      contactEmail: 'financeiro@padaria.com.br',
      contactPhone: '5581999990000',
      remindersEnabled: true,
    });
    await upsertClientFinanceProfile(ctx, {
      clientUlid: client.ulid,
      contactEmail: 'outro@padaria.com.br',
    });
    const rows = await getDb()
      .select()
      .from(financeClientProfiles)
      .where(eq(financeClientProfiles.clientId, client.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      contactEmail: 'outro@padaria.com.br',
      remindersEnabled: false,
    });
    const events = await eventsOf(client.ulid);
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain('padaria.com.br');
    expect(JSON.stringify(events)).not.toContain('5581999990000');
  });

  it('gestor edita o dos vinculados; de outro cliente, 403', async () => {
    const mine = await createClient();
    const other = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
    const ctx = await contextFor(gestor);
    const result = await upsertClientFinanceProfile(ctx, {
      clientUlid: mine.ulid,
      contactEmail: 'a@b.com.br',
    });
    expect(result.profile.clientId).toBe(mine.id);
    await expectRejects(
      upsertClientFinanceProfile(ctx, { clientUlid: other.ulid, contactEmail: 'a@b.com.br' }),
      ForbiddenError,
    );
  });
});
