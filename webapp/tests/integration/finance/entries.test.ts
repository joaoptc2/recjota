import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { clients, documentSequences, financeEntries } from '@/server/db/schema';
import { ConflictError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import {
  cancelEntry,
  createEntry,
  reopenEntry,
  updateEntry,
} from '@/server/modules/finance/entries';
import { RoleName } from '@/shared/enums';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceEntry,
  createFinancePayment,
  financeCategory,
  reloadFinanceEntry,
} from '../../helpers/finance';
import {
  codeOf,
  codeYear,
  eventsOf,
  expectRejects,
  payableInput,
  receivableInput,
} from '../../helpers/finance-core';

/**
 * Títulos (ESPEC-FASES-2-4, H.2.2-C/F, H.3.1 e H.5; passo F4-3): criar um título ou um plano, o
 * código anual sem buraco do a receber, a combinação direção × categoria, o cartão, a edição com
 * `lock_version` (409), o valor abaixo do recebido, cancelar (parcial cancela o saldo; pago recusa)
 * e reabrir — tudo com o histórico em `finance_events`.
 */

beforeEach(async () => {
  await resetDb();
});

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

describe('criar título', () => {
  it('a receber ganha o código do ano (sem buraco), fica em aberto e grava o evento "Criado"', async () => {
    const ctx = await owner();
    const client = await createClient();
    const first = await createEntry(ctx, await receivableInput(client.ulid));
    const second = await createEntry(
      ctx,
      await receivableInput(client.ulid, { description: 'Ensaio de fotos', amount: '900,00' }),
    );

    expect(first.message).toBe('Lançamento a receber criado.');
    const [a] = first.entries;
    const [b] = second.entries;
    expect(a?.code).toBe(codeOf(1));
    expect(a?.codeYear).toBe(codeYear());
    expect(a?.codeSeq).toBe(1);
    expect(b?.code).toBe(codeOf(2));
    expect(a?.status).toBe('open');
    expect(a?.amountCents).toBe(150_000);
    expect(a?.competence).toBe('2027-01-01');
    expect(a?.dueOn).toBe('2027-01-10');
    expect(a?.clientId).toBe(client.id);
    expect(a?.clientVisible).toBe(true);

    const [sequence] = await getDb()
      .select()
      .from(documentSequences)
      .where(eq(documentSequences.scope, 'receivable'));
    expect(sequence?.lastValue).toBe(2);

    const events = await eventsOf(a?.ulid ?? '');
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe('created');
    expect(events[0]?.entity).toBe('entry');
    expect(events[0]?.clientUlid).toBe(client.ulid);
    expect(events[0]?.after).toMatchObject({ code: codeOf(1), amountCents: 150_000 });
    // Sem texto livre no histórico (sobrevive à exclusão LGPD).
    expect(JSON.stringify(events[0]?.after)).not.toContain('Gestão de redes');
  });

  it('a pagar não tem código nem precisa de cliente, e nunca vai para o portal', async () => {
    const ctx = await owner();
    const { entries, message } = await createEntry(
      ctx,
      await payableInput({ clientVisible: 'on' }),
    );
    expect(message).toBe('Lançamento a pagar criado.');
    expect(entries[0]).toMatchObject({
      direction: 'payable',
      code: null,
      codeYear: null,
      codeSeq: null,
      clientId: null,
      counterpartyName: 'Fotógrafo parceiro',
      clientVisible: false,
    });
    const sequences = await getDb().select().from(documentSequences);
    expect(sequences).toEqual([]);
  });

  it('plano de 3 parcelas com sinal de 30%: soma exata, centavos nas primeiras, códigos e grupo em ordem', async () => {
    const ctx = await owner();
    const client = await createClient();
    const { entries, message } = await createEntry(
      ctx,
      await receivableInput(client.ulid, {
        amount: '1.000,01',
        installments: '3',
        downPaymentPercent: '30',
        firstDueOn: '2027-01-31',
      }),
    );
    expect(message).toBe('3 parcelas criadas.');
    expect(entries).toHaveLength(3);
    expect(entries.map((entry) => entry.amountCents)).toEqual([30_000, 35_001, 35_000]);
    expect(entries.reduce((sum, entry) => sum + entry.amountCents, 0)).toBe(100_001);
    expect(entries.map((entry) => entry.code)).toEqual([codeOf(1), codeOf(2), codeOf(3)]);
    expect(entries.map((entry) => entry.installmentNumber)).toEqual([1, 2, 3]);
    expect(new Set(entries.map((entry) => entry.installmentGroup)).size).toBe(1);
    expect(entries[0]?.installmentGroup).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(entries.map((entry) => entry.installmentCount)).toEqual([3, 3, 3]);
    expect(entries.map((entry) => entry.dueOn)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
  });

  it('com mais de uma parcela, o boleto entra depois (422 no campo)', async () => {
    const ctx = await owner();
    const client = await createClient();
    const error = await expectRejects(
      createEntry(
        ctx,
        await receivableInput(client.ulid, {
          installments: '2',
          boletoUrl: 'https://bb.com.br/boleto/1',
        }),
      ),
      ValidationError,
    );
    expect(error.fieldErrors.boletoUrl).toEqual([FINANCE_MESSAGES.boletoWithInstallments]);
  });

  it('categoria de despesa num a receber: 422 com o texto da tela', async () => {
    const ctx = await owner();
    const client = await createClient();
    const freelancer = await financeCategory('freelancer');
    const error = await expectRejects(
      createEntry(ctx, await receivableInput(client.ulid, { categoryUlid: freelancer.ulid })),
      ValidationError,
    );
    expect(error.fieldErrors.categoryUlid).toEqual([
      'A categoria "Freelancer" é de despesa e não pode ser usada num a receber. Escolha uma categoria de receita.',
    ]);
    expect(await getDb().select().from(financeEntries)).toEqual([]);
  });

  it('a receber sem cliente, ou de cliente arquivado, é recusado no campo', async () => {
    const ctx = await owner();
    const missing = await expectRejects(
      createEntry(ctx, await receivableInput('')),
      ValidationError,
    );
    expect(missing.fieldErrors.clientUlid).toEqual([FINANCE_MESSAGES.clientRequired]);

    const archived = await createClient({ deletedAt: new Date() });
    const error = await expectRejects(
      createEntry(ctx, await receivableInput(archived.ulid)),
      ValidationError,
    );
    expect(error.fieldErrors.clientUlid).toEqual([FINANCE_CORE_MESSAGES.clientNotFound]);
  });

  it('cartão: o a pagar vence na fatura; o a receber no cartão é recusado', async () => {
    const ctx = await owner();
    const card = await createFinanceAccount({ kind: 'card', cardClosingDay: 3, cardDueDay: 10 });
    const { entries } = await createEntry(
      ctx,
      await payableInput({
        accountUlid: card.ulid,
        spentOn: '2027-01-05',
        firstDueOn: '2027-01-05',
      }),
    );
    // Compra depois do fechamento (dia 3) entra na fatura de fevereiro, que vence no dia 10.
    expect(entries[0]?.dueOn).toBe('2027-02-10');
    expect(entries[0]?.accountId).toBe(card.id);

    const client = await createClient();
    const error = await expectRejects(
      createEntry(ctx, await receivableInput(client.ulid, { accountUlid: card.ulid })),
      ValidationError,
    );
    expect(error.fieldErrors.accountUlid).toEqual([FINANCE_CORE_MESSAGES.cardOnlyForPayables]);
  });

  it('conta arquivada não recebe lançamento novo', async () => {
    const ctx = await owner();
    const account = await createFinanceAccount({ archivedAt: new Date() });
    const error = await expectRejects(
      createEntry(ctx, await payableInput({ accountUlid: account.ulid })),
      ValidationError,
    );
    expect(error.fieldErrors.accountUlid).toEqual([FINANCE_CORE_MESSAGES.accountArchived]);
  });

  it('gestor e criador não criam título (403)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    await expectRejects(
      createEntry(await contextFor(gestor), await receivableInput(client.ulid)),
      ForbiddenError,
    );
    await expectRejects(
      createEntry(await contextFor(criador), await payableInput()),
      ForbiddenError,
    );
  });
});

function updateInput(
  entry: { ulid: string; lockVersion: number; categoryId: number },
  categoryUlid: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    entryUlid: entry.ulid,
    lockVersion: String(entry.lockVersion),
    categoryUlid,
    description: 'Gestão de redes — jan/2027',
    amount: '1.500,00',
    competence: '2027-01',
    dueOn: '2027-01-10',
    clientVisible: 'on',
    ...overrides,
  };
}

describe('editar título', () => {
  it('com a versão lida: grava, soma a versão e registra valor e vencimento em eventos próprios', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    const category = await financeCategory('producao_foto');
    const { entry: after, message } = await updateEntry(
      ctx,
      updateInput(entry, category.ulid, {
        amount: '1.800,00',
        dueOn: '2027-01-20',
        notes: 'Combinado por telefone',
      }),
    );
    expect(message).toBe(FINANCE_CORE_MESSAGES.entrySaved);
    expect(after.amountCents).toBe(180_000);
    expect(after.dueOn).toBe('2027-01-20');
    expect(after.lockVersion).toBe(entry.lockVersion + 1);
    const events = (await eventsOf(entry.ulid)).map((event) => event.event);
    expect(events).toEqual(['amount_changed', 'due_date_changed', 'updated']);
    const updated = (await eventsOf(entry.ulid)).at(-1);
    expect(updated?.after).toMatchObject({ textFieldsChanged: 'notes' });
    expect(JSON.stringify(updated)).not.toContain('Combinado por telefone');
  });

  it('versão velha → 409 com o estado atual', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    const category = await financeCategory('producao_foto');
    await updateEntry(ctx, updateInput(entry, category.ulid, { description: 'Primeira edição' }));
    const error = await expectRejects(
      updateEntry(ctx, updateInput(entry, category.ulid, { description: 'Segunda edição' })),
      ConflictError,
    );
    expect(error.message).toBe(FINANCE_CORE_MESSAGES.entryConflict(0, 150_000));
    expect((await reloadFinanceEntry(entry.id)).description).toBe('Primeira edição');
  });

  it('valor novo abaixo do que já entrou é recusado; no pago, o valor não muda', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    await createFinancePayment({ entry, principalCents: 50_000 });
    const partial = await reloadFinanceEntry(entry.id);
    const category = await financeCategory('producao_foto');
    const error = await expectRejects(
      updateEntry(ctx, updateInput(partial, category.ulid, { amount: '400,00' })),
      ValidationError,
    );
    expect(error.fieldErrors.amount).toEqual([FINANCE_MESSAGES.amountBelowPaid(50_000)]);

    const paidEntry = await createFinanceEntry();
    await createFinancePayment({ entry: paidEntry });
    const paid = await reloadFinanceEntry(paidEntry.id);
    const paidError = await expectRejects(
      updateEntry(ctx, updateInput(paid, category.ulid, { amount: '2.000,00' })),
      ValidationError,
    );
    expect(paidError.fieldErrors.amount).toEqual([FINANCE_MESSAGES.amountOnlyWhenOpen]);
    // Editar a descrição do pago continua valendo.
    const ok = await updateEntry(
      ctx,
      updateInput(paid, category.ulid, { description: 'Pago, ajustado' }),
    );
    expect(ok.entry.description).toBe('Pago, ajustado');
  });
});

describe('cancelar e reabrir', () => {
  it('parcial cancela o saldo (o recebido fica); reabrir volta a "Em aberto"; os motivos ficam no histórico', async () => {
    const actor = await createUser({ role: RoleName.Admin, name: 'Ana Souza' });
    const ctx = await contextFor(actor);
    const entry = await createFinanceEntry();
    await createFinancePayment({ entry, principalCents: 50_000 });
    const partial = await reloadFinanceEntry(entry.id);

    const canceled = await cancelEntry(ctx, {
      entryUlid: entry.ulid,
      lockVersion: String(partial.lockVersion),
      reason: 'Cliente desistiu do resto',
    });
    expect(canceled.message).toBe(FINANCE_CORE_MESSAGES.entryCanceledPartial(50_000, 100_000));
    expect(canceled.entry).toMatchObject({
      status: 'canceled',
      paidCents: 50_000,
      canceledBy: actor.id,
      cancelReason: 'Cliente desistiu do resto',
    });

    const reopened = await reopenEntry(ctx, {
      entryUlid: entry.ulid,
      lockVersion: String(canceled.entry.lockVersion),
      reason: 'Voltou a contratar',
    });
    expect(reopened.message).toBe(FINANCE_CORE_MESSAGES.entryReopened);
    expect(reopened.entry).toMatchObject({
      status: 'open',
      canceledAt: null,
      canceledBy: null,
      cancelReason: null,
    });
    const events = await eventsOf(entry.ulid);
    expect(events.map((event) => [event.event, event.reason, event.actorLabel])).toEqual([
      ['canceled', 'Cliente desistiu do resto', 'Ana Souza'],
      ['reopened', 'Voltou a contratar', 'Ana Souza'],
    ]);
  });

  it('pago não cancela ("Estorne o recebimento antes"); motivo é obrigatório', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    await createFinancePayment({ entry });
    const paid = await reloadFinanceEntry(entry.id);
    const error = await expectRejects(
      cancelEntry(ctx, {
        entryUlid: entry.ulid,
        lockVersion: String(paid.lockVersion),
        reason: 'Erro',
      }),
      ConflictError,
    );
    expect(error.message).toBe(FINANCE_MESSAGES.paidCannotCancel);

    const open = await createFinanceEntry();
    const missing = await expectRejects(
      cancelEntry(ctx, { entryUlid: open.ulid, lockVersion: String(open.lockVersion), reason: '' }),
      ValidationError,
    );
    expect(missing.fieldErrors.reason).toEqual([FINANCE_MESSAGES.reasonRequired]);
  });

  it('título cancelado não é editado (409) e só o cancelado reabre', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    const canceled = await cancelEntry(ctx, {
      entryUlid: entry.ulid,
      lockVersion: String(entry.lockVersion),
      reason: 'Lançado em duplicidade',
    });
    const category = await financeCategory('producao_foto');
    const error = await expectRejects(
      updateEntry(ctx, updateInput(canceled.entry, category.ulid)),
      ConflictError,
    );
    expect(error.message).toBe(FINANCE_CORE_MESSAGES.entryCanceledEdit);

    const open = await createFinanceEntry();
    await expectRejects(
      reopenEntry(ctx, {
        entryUlid: open.ulid,
        lockVersion: String(open.lockVersion),
        reason: 'Sem motivo',
      }),
      ConflictError,
    );
  });

  it('título anonimizado pela LGPD não muda mais (409)', async () => {
    const ctx = await owner();
    const client = await createClient();
    const entry = await createFinanceEntry({ clientId: client.id });
    await getDb()
      .update(financeEntries)
      .set({ clientId: null, anonymizedAt: new Date(), counterpartyName: 'Cliente excluído' })
      .where(eq(financeEntries.id, entry.id));
    await getDb().delete(clients).where(eq(clients.id, client.id));
    const anonymized = await reloadFinanceEntry(entry.id);
    const error = await expectRejects(
      cancelEntry(ctx, {
        entryUlid: entry.ulid,
        lockVersion: String(anonymized.lockVersion),
        reason: 'Tentativa',
      }),
      ConflictError,
    );
    expect(error.message).toBe(FINANCE_CORE_MESSAGES.entryAnonymized);
  });
});
