import { beforeEach, describe, it } from 'vitest';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { cancelEntry, createEntry, updateEntry } from '@/server/modules/finance/entries';
import { deliverFinanceFile } from '@/server/modules/finance/files';
import { registerInvoice } from '@/server/modules/finance/invoices';
import { registerPayment, voidPayment } from '@/server/modules/finance/payments';
import { upsertClientFinanceProfile } from '@/server/modules/finance/profiles';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceEntry,
  createFinanceFile,
  createFinancePayment,
  financeCategory,
} from '../../helpers/finance';
import {
  expectRejects,
  payableInput,
  paymentInput,
  receivableInput,
} from '../../helpers/finance-core';

/**
 * Isolamento do núcleo do financeiro (ESPEC-FASES-2-4, H.4; passo F4-3): acesso direto por ULID
 * carrega sem escopo e responde **403 pela policy** — gestor sem vínculo, gestor no a pagar,
 * client_admin de outro cliente, client_viewer e criador. ULID que não existe → 404.
 */

beforeEach(async () => {
  await resetDb();
});

async function scenario() {
  const mine = await createClient();
  const other = await createClient();
  const entry = await createFinanceEntry({ clientId: other.id });
  const bill = await createFinanceEntry({ direction: 'payable' });
  const account = await createFinanceAccount();
  const payment = await createFinancePayment({ entry, account, principalCents: 50_000 });
  const category = await financeCategory('producao_foto');
  return { mine, other, entry, bill, account, payment, category };
}

describe('isolamento por cliente e por papel', () => {
  it('gestor sem vínculo: 403 no título, no recebimento, no estorno e no contato de cobrança', async () => {
    const s = await scenario();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [s.mine] });
    const ctx = await contextFor(gestor);
    await expectRejects(createEntry(ctx, await receivableInput(s.other.ulid)), ForbiddenError);
    await expectRejects(registerPayment(ctx, paymentInput(s.entry, s.account)), ForbiddenError);
    await expectRejects(
      voidPayment(ctx, { paymentUlid: s.payment.ulid, reason: 'Lançado em dobro' }),
      ForbiddenError,
    );
    await expectRejects(
      cancelEntry(ctx, { entryUlid: s.entry.ulid, lockVersion: '0', reason: 'Tentativa' }),
      ForbiddenError,
    );
    await expectRejects(
      upsertClientFinanceProfile(ctx, { clientUlid: s.other.ulid, contactEmail: 'x@y.com.br' }),
      ForbiddenError,
    );
  });

  it('gestor (mesmo vinculado) não vê o a pagar da agência nem registra recebimento: 403', async () => {
    const s = await scenario();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [s.other] });
    const ctx = await contextFor(gestor);
    await expectRejects(
      updateEntry(ctx, {
        entryUlid: s.bill.ulid,
        lockVersion: '0',
        categoryUlid: s.category.ulid,
        description: 'Tentativa',
        amount: '1,00',
        competence: '2027-01',
        dueOn: '2027-01-10',
      }),
      ForbiddenError,
    );
    await expectRejects(createEntry(ctx, await payableInput()), ForbiddenError);
    // Vinculado, vê o a receber, mas não registra recebimento (sem `finance.manage`).
    await expectRejects(registerPayment(ctx, paymentInput(s.entry, s.account)), ForbiddenError);
  });

  it('client_admin, client_viewer e criador: nenhum caso de uso da agência', async () => {
    const s = await scenario();
    const clientAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [s.other] });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [s.other] });
    const criador = await createUser({ role: RoleName.Criador, clients: [s.other] });
    for (const user of [clientAdmin, viewer, criador]) {
      const ctx = await contextFor(user);
      await expectRejects(createEntry(ctx, await receivableInput(s.other.ulid)), ForbiddenError);
      await expectRejects(registerPayment(ctx, paymentInput(s.entry, s.account)), ForbiddenError);
      await expectRejects(
        registerInvoice(ctx, {
          clientUlid: s.other.ulid,
          number: '1',
          issuedOn: '2027-01-08',
          amount: '1,00',
          entryUlids: [s.entry.ulid],
        }),
        ForbiddenError,
      );
    }
  });

  it('arquivo: o client_admin do cliente só baixa o visível; de outro cliente, 403', async () => {
    const s = await scenario();
    const visible = await createFinanceFile({
      entry: s.entry,
      columns: { kind: 'boleto', visibleToClient: true },
    });
    const hidden = await createFinanceFile({ entry: s.entry });
    const own = await createUser({ role: RoleName.ClientAdmin, clients: [s.other] });
    const stranger = await createUser({ role: RoleName.ClientAdmin, clients: [s.mine] });
    // O arquivo da fábrica não existe no disco: a policy passou e a entrega dá 404.
    await expectRejects(deliverFinanceFile(await contextFor(own), visible.ulid), NotFoundError);
    await expectRejects(deliverFinanceFile(await contextFor(own), hidden.ulid), ForbiddenError);
    await expectRejects(
      deliverFinanceFile(await contextFor(stranger), visible.ulid),
      ForbiddenError,
    );
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [s.other] });
    await expectRejects(deliverFinanceFile(await contextFor(viewer), visible.ulid), ForbiddenError);
  });

  it('ULID inexistente → 404 (não 403)', async () => {
    const ctx = await contextFor(await createUser({ role: RoleName.Owner }));
    await expectRejects(
      cancelEntry(ctx, {
        entryUlid: '01JZZZZZZZZZZZZZZZZZZZZZZZ',
        lockVersion: '0',
        reason: 'Lançado em dobro',
      }),
      NotFoundError,
    );
    await expectRejects(
      voidPayment(ctx, { paymentUlid: 'nao-e-ulid', reason: 'Lançado em dobro' }),
      NotFoundError,
    );
  });
});
