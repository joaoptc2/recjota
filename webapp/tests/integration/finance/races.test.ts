import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { documentSequences, financeEntries, financePayments } from '@/server/db/schema';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { createEntry } from '@/server/modules/finance/entries';
import { registerPayment, voidPayment } from '@/server/modules/finance/payments';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceEntry,
  reloadFinanceEntry,
} from '../../helpers/finance';
import { codeOf, paymentInput, receivableInput } from '../../helpers/finance-core';

/**
 * Corridas do núcleo do financeiro (ESPEC-FASES-2-4, H.9 "Concorrência" e H.11; passo F4-3): 50
 * títulos em paralelo saem com códigos sem buraco nem repetição (a sequência é linha travada); a
 * mesma chave do formulário duas vezes ao mesmo tempo grava um recebimento só; dois recebimentos
 * do saldo inteiro ao mesmo tempo não passam do valor; recebimento × estorno no mesmo título ficam
 * coerentes (Σ principal não estornado = `paid_cents`).
 */

beforeEach(async () => {
  await resetDb();
});

async function invariant(entryId: number) {
  const entry = await reloadFinanceEntry(entryId);
  const payments = await getDb()
    .select()
    .from(financePayments)
    .where(eq(financePayments.entryId, entryId));
  const active = payments
    .filter((payment) => payment.voidedAt === null)
    .reduce((sum, payment) => sum + Number(payment.principalCents), 0);
  expect(entry.paidCents).toBe(active);
  expect(entry.status).toBe(entry.paidCents >= entry.amountCents ? 'paid' : 'open');
  return { entry, payments };
}

describe('corridas', () => {
  it('50 títulos a receber em paralelo: códigos 1 a 50, sem buraco nem repetição', async () => {
    const ctx = await contextFor(await createUser({ role: RoleName.Owner }));
    const client = await createClient();
    const input = await receivableInput(client.ulid);
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        createEntry(ctx, { ...input, description: `Parcela avulsa ${index + 1}` }),
      ),
    );
    expect(results.every((result) => result.entries.length === 1)).toBe(true);
    const rows = await getDb()
      .select({ code: financeEntries.code, seq: financeEntries.codeSeq })
      .from(financeEntries)
      .orderBy(asc(financeEntries.codeSeq));
    expect(rows.map((row) => row.seq)).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
    expect(rows.at(-1)?.code).toBe(codeOf(50));
    const [sequence] = await getDb()
      .select()
      .from(documentSequences)
      .where(eq(documentSequences.scope, 'receivable'));
    expect(sequence?.lastValue).toBe(50);
  });

  it('a transação que cai depois de numerar devolve o número (sem buraco)', async () => {
    const ctx = await contextFor(await createUser({ role: RoleName.Owner }));
    const client = await createClient();
    const good = await receivableInput(client.ulid);
    const bad = { ...good, description: 'Falha proposital' };
    // Um trigger de teste derruba o INSERT do título **depois** de a numeração ter rodado.
    await getDb().execute(sql`
      create or replace function zz_test_fail_entry() returns trigger language plpgsql as $$
      begin
        if new.description = 'Falha proposital' then
          raise exception 'falha proposital';
        end if;
        return new;
      end $$
    `);
    await getDb().execute(sql`
      create trigger zz_test_fail_entry before insert on finance_entries
      for each row execute function zz_test_fail_entry()
    `);
    try {
      const settled = await Promise.allSettled([
        createEntry(ctx, good),
        createEntry(ctx, bad),
        createEntry(ctx, good),
        createEntry(ctx, bad),
        createEntry(ctx, good),
      ]);
      expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(2);
    } finally {
      await getDb().execute(sql`drop trigger if exists zz_test_fail_entry on finance_entries`);
      await getDb().execute(sql`drop function if exists zz_test_fail_entry()`);
    }
    const rows = await getDb()
      .select({ seq: financeEntries.codeSeq })
      .from(financeEntries)
      .orderBy(asc(financeEntries.codeSeq));
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3]);
    const [sequence] = await getDb()
      .select()
      .from(documentSequences)
      .where(eq(documentSequences.scope, 'receivable'));
    expect(sequence?.lastValue).toBe(3);
  });

  it('a mesma chave do formulário duas vezes ao mesmo tempo: um recebimento só', async () => {
    const ctx = await contextFor(await createUser({ role: RoleName.Owner }));
    const entry = await createFinanceEntry();
    const account = await createFinanceAccount();
    const input = paymentInput(entry, account, { idempotencyKey: randomUUID() });
    const [a, b] = await Promise.all([registerPayment(ctx, input), registerPayment(ctx, input)]);
    expect([a.alreadyRecorded, b.alreadyRecorded].sort()).toEqual([false, true]);
    expect(a.payment.ulid).toBe(b.payment.ulid);
    const { payments, entry: after } = await invariant(entry.id);
    expect(payments).toHaveLength(1);
    expect(after.status).toBe('paid');
  });

  it('dois recebimentos do saldo inteiro ao mesmo tempo (chaves diferentes): só um entra', async () => {
    const ctx = await contextFor(await createUser({ role: RoleName.Owner }));
    const entry = await createFinanceEntry();
    const account = await createFinanceAccount();
    const settled = await Promise.allSettled([
      registerPayment(ctx, paymentInput(entry, account)),
      registerPayment(ctx, paymentInput(entry, account)),
    ]);
    const rejected = settled.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    const { payments } = await invariant(entry.id);
    expect(payments).toHaveLength(1);
  });

  it('recebimento × estorno no mesmo título: o recebido sempre bate com os recebimentos', async () => {
    const ctx = await contextFor(await createUser({ role: RoleName.Owner }));
    const account = await createFinanceAccount();
    for (let round = 0; round < 5; round += 1) {
      const entry = await createFinanceEntry();
      const first = await registerPayment(ctx, paymentInput(entry, account, { cash: '500,00' }));
      const settled = await Promise.allSettled([
        voidPayment(ctx, { paymentUlid: first.payment.ulid, reason: 'Engano' }),
        registerPayment(ctx, paymentInput(first.entry, account, { cash: '500,00' })),
      ]);
      for (const result of settled) {
        if (result.status === 'rejected') {
          expect(
            result.reason instanceof ConflictError || result.reason instanceof ValidationError,
          ).toBe(true);
        }
      }
      await invariant(entry.id);
    }
  });
});
