import { beforeEach, describe, expect, it } from 'vitest';
import { ForbiddenError } from '@/server/lib/errors';
import { marginByClient } from '@/server/modules/finance/cashflow';
import { RoleName } from '@/shared/enums';
import { marginPercentText } from '@/shared/finance-view';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceEntry,
  createFinancePayment,
  type FinanceAccountRow,
  financeCategory,
} from '../../helpers/finance';
import { expectRejects } from '../../helpers/finance-core';

/**
 * Margem por cliente (ESPEC-FASES-2-4, H.5 e H.1 E8; passo F4-7): recebido − devoluções −
 * despesas pagas ligadas ao cliente, por regime de caixa. Sem despesa ligada, "indisponível" com o
 * texto do que fazer (nunca 100%). "Hoje" é 12/01/2027 em Recife.
 */

const NOW = new Date('2027-01-12T15:00:00.000Z');

beforeEach(async () => {
  await resetDb();
});

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

async function received(
  clientId: number,
  account: FinanceAccountRow,
  cents: number,
  paidOn: string,
) {
  const entry = await createFinanceEntry({ clientId, amountCents: cents });
  await createFinancePayment({ entry, account, columns: { paidOn } });
}

async function paid(
  clientId: number | null,
  account: FinanceAccountRow,
  cents: number,
  paidOn: string,
  systemKey = 'freelancer',
) {
  const entry = await createFinanceEntry({
    direction: 'payable',
    clientId,
    categoryId: (await financeCategory(systemKey)).id,
    amountCents: cents,
  });
  await createFinancePayment({ entry, account, columns: { paidOn } });
}

async function scenario() {
  const x = await createClient({ name: 'Clínica Sol' });
  const y = await createClient({ name: 'Padaria Lua' });
  const z = await createClient({ name: 'Estúdio Mar' });
  const account = await createFinanceAccount();
  const personal = await createFinanceAccount({ name: 'Conta pessoal', isBusiness: false });
  // X: R$ 3.000 + R$ 2.000 (na conta pessoal: conta igual) recebidos; R$ 1.000 de freelancer e
  // R$ 500 devolvidos em janeiro. Em dezembro, R$ 10.000 recebidos (fora do mês).
  await received(x.id, account, 300_000, '2027-01-05');
  await received(x.id, personal, 200_000, '2027-01-07');
  await paid(x.id, account, 100_000, '2027-01-06');
  await paid(x.id, account, 50_000, '2027-01-08', 'devolucao_cliente');
  await received(x.id, account, 1_000_000, '2026-12-15');
  // Y: fee recebido, nenhuma despesa ligada.
  await received(y.id, account, 300_000, '2027-01-10');
  // Z: só despesa ligada, nada recebido.
  await paid(z.id, account, 70_000, '2027-01-09');
  // Despesa da agência sem cliente: fora da margem por cliente.
  await paid(null, account, 999_000, '2027-01-04');
  // Recebimento estornado: fora.
  const voided = await createFinanceEntry({ clientId: y.id, amountCents: 800_000 });
  await createFinancePayment({
    entry: voided,
    account,
    settle: false,
    columns: { paidOn: '2027-01-11', voidedAt: NOW, voidReason: 'Lançado em dobro' },
  });
  return { x, y, z };
}

describe('margem por cliente', () => {
  it('este mês: recebido − devoluções − despesas ligadas; sem despesa ligada, indisponível com o que fazer', async () => {
    const s = await scenario();
    const view = await marginByClient(await owner(), { period: 'mes', now: NOW });
    expect(view.period).toBe('mes');
    expect(view.periodLabel).toBe('Este mês');
    expect(view.from).toBe('2027-01-01');
    expect(view.to).toBe('2027-01-12');
    expect(view.hasReceipts).toBe(true);
    expect(view.rows).toEqual([
      {
        clientUlid: s.x.ulid,
        clientName: 'Clínica Sol',
        receivedCents: 500_000,
        refundCents: 50_000,
        expenseCents: 100_000,
        marginCents: 350_000,
        // 3.500 / 4.500 = 77,78%.
        marginBps: 7778,
        hint: null,
      },
      {
        clientUlid: s.y.ulid,
        clientName: 'Padaria Lua',
        receivedCents: 300_000,
        refundCents: 0,
        expenseCents: 0,
        marginCents: null,
        marginBps: null,
        hint: FINANCE_MESSAGES.marginNeedsExpenses,
      },
      {
        clientUlid: s.z.ulid,
        clientName: 'Estúdio Mar',
        receivedCents: 0,
        refundCents: 0,
        expenseCents: 70_000,
        marginCents: null,
        marginBps: null,
        hint: null,
      },
    ]);
    expect(marginPercentText(view.rows[0]?.marginBps ?? 0)).toBe('77,78%');
  });

  it('12 meses inclui dezembro; período desconhecido volta para "Este mês"', async () => {
    const s = await scenario();
    const ctx = await owner();
    const year = await marginByClient(ctx, { period: '12meses', now: NOW });
    expect(year.from).toBe('2026-02-01');
    expect(year.rows.find((row) => row.clientUlid === s.x.ulid)?.receivedCents).toBe(1_500_000);
    const quarter = await marginByClient(ctx, { period: 'trimestre', now: NOW });
    expect(quarter.periodLabel).toBe('Últimos 3 meses');
    expect(quarter.from).toBe('2026-11-01');
    const unknown = await marginByClient(ctx, { period: 'semana', now: NOW });
    expect(unknown.period).toBe('mes');
  });

  it('margem negativa sai com o sinal', async () => {
    const x = await createClient({ name: 'Clínica Sol' });
    const account = await createFinanceAccount();
    await received(x.id, account, 100_000, '2027-01-05');
    await paid(x.id, account, 104_000, '2027-01-06');
    const view = await marginByClient(await owner(), { now: NOW });
    expect(view.rows[0]?.marginCents).toBe(-4_000);
    expect(view.rows[0]?.marginBps).toBe(-400);
    expect(marginPercentText(-400)).toBe('-4%');
  });

  it('sem recebimento no período: lista vazia e o estado vazio da tela', async () => {
    const view = await marginByClient(await owner(), { now: NOW });
    expect(view.rows).toEqual([]);
    expect(view.hasReceipts).toBe(false);
  });

  it('gestor, criador e cliente: 403 (margem é do financeiro inteiro)', async () => {
    const s = await scenario();
    for (const role of [RoleName.Gestor, RoleName.Criador, RoleName.ClientAdmin]) {
      const ctx = await contextFor(await createUser({ role, clients: [s.x] }));
      await expectRejects(marginByClient(ctx, { now: NOW }), ForbiddenError);
    }
  });
});
