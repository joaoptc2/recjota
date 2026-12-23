import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { systemContext } from '@/server/authz/context';
import { getDb, withTransaction } from '@/server/db/client';
import {
  clients,
  documentSequences,
  financeEntries,
  financeRecurrenceAmounts,
  financeRecurrences,
  NotificationType,
  notifications,
} from '@/server/db/schema';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { financeActor } from '@/server/modules/finance/events';
import { generateRecurrenceEntries } from '@/server/modules/finance/generator';
import { sendRecurrenceAlerts } from '@/server/modules/finance/recurrence-alerts';
import {
  adjustRecurrence,
  createRecurrence,
  endRecurrence,
  findRecurrenceByUlid,
  pauseRecurrence,
  resumeRecurrence,
} from '@/server/modules/finance/recurrences';
import { RoleName } from '@/shared/enums';
import { competenceLabel } from '@/shared/finance-view';
import { addMonthsToCompetence, dayInMonthOf, monthOf } from '@/shared/rules/finance';
import { RECURRENCE_MESSAGES } from '@/shared/rules/finance-recurrence';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { attachUserToClient, createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinancePayment,
  createFinanceRecurrence,
  financeCategory,
  reloadFinanceEntry,
} from '../../helpers/finance';
import { codeOf, eventsOf, expectRejects, recifeToday } from '../../helpers/finance-core';
import { captureLogger } from '../../helpers/log-capture';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Fee mensal (ESPEC-FASES-2-4, H.2.2-B, H.5 e H.11 `recurrences.test.ts`; passo F4-5; F-D16):
 * gerar N meses (2 à frente), dia 31 = último dia, idempotência sem queimar número, pausa sem
 * retroativo, reajuste só em aberto e sem recebimento, fim com e sem cancelamento e os avisos de
 * reajuste e de fim uma vez só.
 */

beforeEach(async () => {
  await resetDb();
  await resetRedis();
});

const SYSTEM = financeActor(systemContext());

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

async function entriesOf(recurrenceId: number) {
  return getDb()
    .select()
    .from(financeEntries)
    .where(eq(financeEntries.recurrenceId, recurrenceId))
    .orderBy(asc(financeEntries.competence));
}

async function generate(recurrenceId: number, today: string) {
  return withTransaction((tx) =>
    generateRecurrenceEntries(tx, recurrenceId, today, { actor: SYSTEM, createdBy: null }),
  );
}

async function reloadRecurrence(id: number) {
  const [row] = await getDb()
    .select()
    .from(financeRecurrences)
    .where(eq(financeRecurrences.id, id));
  if (row === undefined) throw new Error('fee sumiu');
  return row;
}

async function feeInput(clientUlid: string, overrides: Record<string, unknown> = {}) {
  const category = await financeCategory('fee_mensal');
  return {
    clientUlid,
    description: 'Gestão de redes',
    amount: '3.000,00',
    categoryUlid: category.ulid,
    dueDay: '10',
    dueMonthOffset: '0',
    startsOn: monthOf(recifeToday()).slice(0, 7),
    ...overrides,
  };
}

describe('criar fee mensal', () => {
  it('grava o fee, a primeira linha de valor e já gera o mês de hoje e os 2 seguintes, com código sem buraco, descrição com o mês e o histórico', async () => {
    const ctx = await owner();
    const client = await createClient({ name: 'Padaria Sol' });
    const account = await createFinanceAccount();
    const result = await createRecurrence(
      ctx,
      await feeInput(client.ulid, { accountUlid: account.ulid }),
    );
    const thisMonth = monthOf(recifeToday());
    const months = [0, 1, 2].map((n) => addMonthsToCompetence(thisMonth, n));

    expect(result.message).toBe('Fee criado. 3 parcelas já estão em A receber.');
    expect(result.recurrence.status).toBe('active');
    expect(result.recurrence.monthsAhead).toBe(2);
    expect(result.recurrence.nextCompetence).toBe(addMonthsToCompetence(thisMonth, 3));
    const entries = await entriesOf(result.recurrence.id);
    expect(entries.map((entry) => entry.competence)).toEqual(months);
    expect(entries.map((entry) => entry.dueOn)).toEqual(months.map((m) => dayInMonthOf(m, 10)));
    expect(entries.map((entry) => entry.code)).toEqual([codeOf(1), codeOf(2), codeOf(3)]);
    expect(entries.map((entry) => entry.description)).toEqual(
      months.map((m) => `Gestão de redes — ${competenceLabel(m)}`),
    );
    for (const entry of entries) {
      expect(entry).toMatchObject({
        direction: 'receivable',
        status: 'open',
        clientId: client.id,
        accountId: account.id,
        amountCents: 300_000,
        clientVisible: true,
        paymentMethod: 'pix',
      });
    }
    const amounts = await getDb()
      .select()
      .from(financeRecurrenceAmounts)
      .where(eq(financeRecurrenceAmounts.recurrenceId, result.recurrence.id));
    expect(amounts).toHaveLength(1);
    expect(amounts[0]).toMatchObject({ validFrom: thisMonth, amountCents: 300_000 });

    const feeEvents = await eventsOf(result.recurrence.ulid);
    expect(feeEvents.map((event) => event.event)).toEqual(['recurrence_created']);
    expect(feeEvents[0]?.clientUlid).toBe(client.ulid);
    expect(JSON.stringify(feeEvents[0]?.after)).not.toContain('Gestão de redes');
    const entryEvents = await eventsOf(entries[0]?.ulid ?? '');
    expect(entryEvents.map((event) => event.event)).toEqual(['created']);
    expect(entryEvents[0]?.after).toMatchObject({ recurrenceUlid: result.recurrence.ulid });
  });

  it('começando no mês que vem com 1 mês à frente: só esse mês sai agora', async () => {
    const ctx = await owner();
    const client = await createClient();
    const next = addMonthsToCompetence(monthOf(recifeToday()), 1);
    const result = await createRecurrence(
      ctx,
      await feeInput(client.ulid, { startsOn: next.slice(0, 7), monthsAhead: '1' }),
    );
    expect(result.entries.map((entry) => entry.competence)).toEqual([next]);
    expect(result.message).toBe('Fee criado. 1 parcela já está em A receber.');
  });

  it('gestor não cria (403); categoria que não é de receita, cartão e cliente inexistente voltam 422', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor });
    await attachUserToClient(gestor, client);
    await expectRejects(
      createRecurrence(await contextFor(gestor), await feeInput(client.ulid)),
      ForbiddenError,
    );
    const ctx = await owner();
    const expense = await financeCategory('freelancer');
    const notIncome = await expectRejects(
      createRecurrence(ctx, await feeInput(client.ulid, { categoryUlid: expense.ulid })),
      ValidationError,
    );
    expect(notIncome.fieldErrors.categoryUlid).toEqual([
      RECURRENCE_MESSAGES.categoryNotIncome(expense.name),
    ]);
    const card = await createFinanceAccount({ kind: 'card' });
    await expectRejects(
      createRecurrence(ctx, await feeInput(client.ulid, { accountUlid: card.ulid })),
      ValidationError,
    );
    await expectRejects(
      createRecurrence(ctx, await feeInput('01JABCDEFGHJKMNPQRSTVWXYZ0')),
      ValidationError,
    );
    expect(await getDb().select().from(financeRecurrences)).toEqual([]);
  });

  it('admin cria; cliente arquivado não recebe fee novo', async () => {
    const admin = await contextFor(await createUser({ role: RoleName.Admin }));
    const client = await createClient();
    await createRecurrence(admin, await feeInput(client.ulid));
    const archived = await createClient();
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, archived.id));
    await expectRejects(createRecurrence(admin, await feeInput(archived.ulid)), ValidationError);
  });
});

describe('gerador', () => {
  it('dia 31 = último dia (fevereiro bissexto, abril de 30) e 3 meses à frente', async () => {
    const { recurrence } = await createFinanceRecurrence({
      dueDay: 31,
      startsOn: '2028-01-01',
      monthsAhead: 3,
    });
    const result = await generate(recurrence.id, '2028-01-02');
    expect(result.status).toBe('done');
    expect((await entriesOf(recurrence.id)).map((entry) => entry.dueOn)).toEqual([
      '2028-01-31',
      '2028-02-29',
      '2028-03-31',
      '2028-04-30',
    ]);
    expect((await reloadRecurrence(recurrence.id)).nextCompetence).toBe('2028-05-01');
  });

  it('idempotente: rodar de novo no mesmo dia não cria nada nem gasta número; o mês que já existe é pulado sem queimar número', async () => {
    const { recurrence } = await createFinanceRecurrence({ startsOn: '2027-01-01' });
    await generate(recurrence.id, '2027-01-05');
    const again = await generate(recurrence.id, '2027-01-05');
    expect(again).toMatchObject({ status: 'done', entries: [] });
    expect(await entriesOf(recurrence.id)).toHaveLength(3);
    const [sequence] = await getDb()
      .select()
      .from(documentSequences)
      .where(eq(documentSequences.scope, 'receivable'));
    expect(sequence?.lastValue).toBe(3);

    // O cursor volta (restauração, conserto à mão): abril já gerado por fora é pulado.
    await getDb()
      .update(financeRecurrences)
      .set({ nextCompetence: '2027-02-01' })
      .where(eq(financeRecurrences.id, recurrence.id));
    const catchUp = await generate(recurrence.id, '2027-02-01');
    expect(catchUp.status === 'done' && catchUp.entries.map((entry) => entry.competence)).toEqual([
      '2027-04-01',
    ]);
    const [after] = await getDb()
      .select()
      .from(documentSequences)
      .where(eq(documentSequences.scope, 'receivable'));
    expect(after?.lastValue).toBe(4);
    expect((await entriesOf(recurrence.id)).map((entry) => entry.code)).toEqual([
      codeOf(1),
      codeOf(2),
      codeOf(3),
      codeOf(4),
    ]);
  });

  it('pausado, encerrado e de cliente arquivado não geram; o travado por outra transação é pulado com SKIP LOCKED', async () => {
    const paused = (await createFinanceRecurrence({ status: 'paused' })).recurrence;
    expect(await generate(paused.id, '2027-01-05')).toEqual({
      status: 'skipped',
      reason: 'inactive',
    });
    const ended = (await createFinanceRecurrence({ status: 'ended' })).recurrence;
    expect(await generate(ended.id, '2027-01-05')).toEqual({
      status: 'skipped',
      reason: 'inactive',
    });
    const archivedClient = await createClient();
    await getDb()
      .update(clients)
      .set({ deletedAt: new Date() })
      .where(eq(clients.id, archivedClient.id));
    const archived = (await createFinanceRecurrence({ clientId: archivedClient.id })).recurrence;
    expect(await generate(archived.id, '2027-01-05')).toEqual({
      status: 'skipped',
      reason: 'client_archived',
    });

    const active = (await createFinanceRecurrence()).recurrence;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = withTransaction(async (tx) => {
      await tx
        .select()
        .from(financeRecurrences)
        .where(eq(financeRecurrences.id, active.id))
        .for('update');
      await held;
    });
    // Dá tempo de a trava ser pega.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const skipped = await withTransaction((tx) =>
      generateRecurrenceEntries(tx, active.id, '2027-01-05', {
        actor: SYSTEM,
        createdBy: null,
        skipLocked: true,
      }),
    );
    release();
    await holder;
    expect(skipped).toEqual({ status: 'locked' });
    expect(await entriesOf(active.id)).toEqual([]);
  });

  it('duas gerações do mesmo fee ao mesmo tempo (sem a trava da rotina) não duplicam mês nem abrem buraco', async () => {
    const { recurrence } = await createFinanceRecurrence({ startsOn: '2027-01-01' });
    const results = await Promise.all([
      generate(recurrence.id, '2027-01-05'),
      generate(recurrence.id, '2027-01-05'),
    ]);
    const created = results.flatMap((result) => (result.status === 'done' ? result.entries : []));
    expect(created).toHaveLength(3);
    const entries = await entriesOf(recurrence.id);
    expect(entries.map((entry) => entry.competence)).toEqual([
      '2027-01-01',
      '2027-02-01',
      '2027-03-01',
    ]);
    expect(entries.map((entry) => entry.codeSeq).sort()).toEqual([1, 2, 3]);
  });
});

describe('pausar e retomar', () => {
  it('pausa não gera; ao retomar o cursor pula para o mês atual, sem cobrar os meses da pausa', async () => {
    const ctx = await owner();
    const thisMonth = monthOf(recifeToday());
    const { recurrence } = await createFinanceRecurrence({
      startsOn: addMonthsToCompetence(thisMonth, -5),
      nextCompetence: addMonthsToCompetence(thisMonth, -3),
    });
    const paused = await pauseRecurrence(ctx, {
      recurrenceUlid: recurrence.ulid,
      lockVersion: String(recurrence.lockVersion),
    });
    expect(paused.message).toBe(RECURRENCE_MESSAGES.paused);
    expect(paused.recurrence.status).toBe('paused');
    await expectRejects(
      pauseRecurrence(ctx, {
        recurrenceUlid: recurrence.ulid,
        lockVersion: String(paused.recurrence.lockVersion),
      }),
      ConflictError,
    );
    expect(await generate(recurrence.id, recifeToday())).toEqual({
      status: 'skipped',
      reason: 'inactive',
    });

    // Versão velha (o formulário aberto antes da pausa) → 409.
    await expectRejects(
      resumeRecurrence(ctx, {
        recurrenceUlid: recurrence.ulid,
        lockVersion: String(recurrence.lockVersion),
      }),
      ConflictError,
    );
    const resumed = await resumeRecurrence(ctx, {
      recurrenceUlid: recurrence.ulid,
      lockVersion: String(paused.recurrence.lockVersion),
    });
    expect(resumed.recurrence.status).toBe('active');
    const months = (await entriesOf(recurrence.id)).map((entry) => entry.competence);
    expect(months).toEqual([0, 1, 2].map((n) => addMonthsToCompetence(thisMonth, n)));
    expect(resumed.message).toBe(RECURRENCE_MESSAGES.resumed(3));
    expect(resumed.recurrence.nextCompetence).toBe(addMonthsToCompetence(thisMonth, 3));
    const events = (await eventsOf(recurrence.ulid)).map((event) => event.event);
    expect(events).toEqual(['recurrence_paused', 'recurrence_resumed']);
  });

  it('gestor vinculado vê, mas não pausa (403); ULID inexistente → 404', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor });
    await attachUserToClient(gestor, client);
    const { recurrence } = await createFinanceRecurrence({ clientId: client.id });
    await expectRejects(
      pauseRecurrence(await contextFor(gestor), {
        recurrenceUlid: recurrence.ulid,
        lockVersion: String(recurrence.lockVersion),
      }),
      ForbiddenError,
    );
    const outsider = await createUser({ role: RoleName.Gestor });
    await expectRejects(
      pauseRecurrence(await contextFor(outsider), {
        recurrenceUlid: recurrence.ulid,
        lockVersion: String(recurrence.lockVersion),
      }),
      ForbiddenError,
    );
    await expectRejects(findRecurrenceByUlid('01JABCDEFGHJKMNPQRSTVWXYZ0'), NotFoundError);
  });
});

describe('reajuste', () => {
  it('só os títulos em aberto e sem recebimento a partir do mês mudam; o pago e o parcial ficam; o próximo mês gerado já sai com o valor novo', async () => {
    const ctx = await owner();
    const { recurrence } = await createFinanceRecurrence({ startsOn: '2027-01-01' });
    await generate(recurrence.id, '2027-01-05');
    const [jan, feb, mar] = await entriesOf(recurrence.id);
    if (jan === undefined || feb === undefined || mar === undefined)
      throw new Error('sem parcelas');
    await createFinancePayment({ entry: jan });
    await createFinancePayment({ entry: mar, principalCents: 50_000 });
    const fee = await reloadRecurrence(recurrence.id);

    const result = await adjustRecurrence(ctx, {
      recurrenceUlid: recurrence.ulid,
      lockVersion: String(fee.lockVersion),
      adjustmentMode: 'percent',
      percent: '4,62',
      validFrom: '2027-01',
    });
    expect(result.newAmountCents).toBe(313_860);
    expect(result.updated).toEqual([{ ulid: feb.ulid, fromCents: 300_000, toCents: 313_860 }]);
    expect(result.keptPartial).toEqual([{ ulid: mar.ulid, competence: '2027-03-01' }]);
    expect(result.message).toBe(
      `Reajuste aplicado. As parcelas em aberto a partir de jan/2027 foram atualizadas; as pagas não mudam. ${RECURRENCE_MESSAGES.adjustmentKeptPartial(1)}`,
    );
    expect((await reloadFinanceEntry(jan.id)).amountCents).toBe(300_000);
    expect((await reloadFinanceEntry(feb.id)).amountCents).toBe(313_860);
    expect((await reloadFinanceEntry(mar.id)).amountCents).toBe(300_000);
    const febEvents = (await eventsOf(feb.ulid)).map((event) => event.event);
    expect(febEvents).toEqual(['created', 'amount_changed']);
    expect((await eventsOf(recurrence.ulid)).map((event) => event.event)).toEqual([
      'recurrence_adjusted',
    ]);

    // A linha do mês já existia (a primeira): foi trocada, não duplicada.
    const amounts = await getDb()
      .select()
      .from(financeRecurrenceAmounts)
      .where(eq(financeRecurrenceAmounts.recurrenceId, recurrence.id));
    expect(amounts.map((amount) => [amount.validFrom, amount.amountCents])).toEqual([
      ['2027-01-01', 313_860],
    ]);
    await generate(recurrence.id, '2027-02-01');
    const april = (await entriesOf(recurrence.id)).at(-1);
    expect(april).toMatchObject({ competence: '2027-04-01', amountCents: 313_860 });
  });

  it('valor novo a partir de um mês; versão velha → 409; antes do primeiro mês → 422; encerrado → 409', async () => {
    const ctx = await owner();
    const { recurrence } = await createFinanceRecurrence({ startsOn: '2027-01-01' });
    await generate(recurrence.id, '2027-01-05');
    const fee = await reloadRecurrence(recurrence.id);
    await expectRejects(
      adjustRecurrence(ctx, {
        recurrenceUlid: recurrence.ulid,
        lockVersion: String(fee.lockVersion - 1),
        adjustmentMode: 'amount',
        newAmount: '3.500,00',
        validFrom: '2027-03',
      }),
      ConflictError,
    );
    const before = await expectRejects(
      adjustRecurrence(ctx, {
        recurrenceUlid: recurrence.ulid,
        lockVersion: String(fee.lockVersion),
        adjustmentMode: 'amount',
        newAmount: '3.500,00',
        validFrom: '2026-12',
      }),
      ValidationError,
    );
    expect(before.fieldErrors.validFrom).toEqual([
      RECURRENCE_MESSAGES.validFromBeforeStart('2027-01-01'),
    ]);
    const result = await adjustRecurrence(ctx, {
      recurrenceUlid: recurrence.ulid,
      lockVersion: String(fee.lockVersion),
      adjustmentMode: 'amount',
      newAmount: '3.500,00',
      validFrom: '2027-03',
    });
    expect(result.updated.map((item) => item.toCents)).toEqual([350_000]);
    expect((await entriesOf(recurrence.id)).map((entry) => entry.amountCents)).toEqual([
      300_000, 300_000, 350_000,
    ]);
    const ended = await endRecurrence(ctx, {
      recurrenceUlid: recurrence.ulid,
      lockVersion: String(result.recurrence.lockVersion),
      lastCompetence: '2027-03',
    });
    const closed = await expectRejects(
      adjustRecurrence(ctx, {
        recurrenceUlid: recurrence.ulid,
        lockVersion: String(ended.recurrence.lockVersion),
        adjustmentMode: 'amount',
        newAmount: '4.000,00',
        validFrom: '2027-03',
      }),
      ConflictError,
    );
    expect(closed.message).toBe(RECURRENCE_MESSAGES.ended);
  });
});

describe('encerrar', () => {
  it('com a caixa marcada, cancela as parcelas em aberto depois do último mês (o recebido fica) e encerra', async () => {
    const ctx = await owner();
    const { recurrence } = await createFinanceRecurrence({ startsOn: '2027-01-01' });
    await generate(recurrence.id, '2027-01-05');
    const [, , mar] = await entriesOf(recurrence.id);
    if (mar === undefined) throw new Error('sem março');
    await createFinancePayment({ entry: mar, principalCents: 10_000 });
    const fee = await reloadRecurrence(recurrence.id);
    const result = await endRecurrence(ctx, {
      recurrenceUlid: recurrence.ulid,
      lockVersion: String(fee.lockVersion),
      lastCompetence: '2027-02',
      cancelOpenAfter: 'on',
    });
    expect(result.message).toBe(
      'Fee encerrado. A última parcela é a de fev/2027; 1 parcela em aberto depois dela foi cancelada.',
    );
    expect(result.recurrence).toMatchObject({ status: 'ended', endsOn: '2027-02-01' });
    const after = await reloadFinanceEntry(mar.id);
    expect(after).toMatchObject({
      status: 'canceled',
      paidCents: 10_000,
      cancelReason: 'Fee encerrado em fev/2027.',
    });
    expect((await entriesOf(recurrence.id)).map((entry) => entry.status)).toEqual([
      'open',
      'open',
      'canceled',
    ]);
    expect((await eventsOf(recurrence.ulid)).map((event) => event.event)).toEqual([
      'recurrence_ended',
    ]);
    // Encerrado não gera mais nada.
    expect(await generate(recurrence.id, '2027-06-01')).toEqual({
      status: 'skipped',
      reason: 'inactive',
    });
  });

  it('sem a caixa, as de depois ficam (e voltam listadas); último mês além do gerado gera o que faltava', async () => {
    const ctx = await owner();
    const first = (await createFinanceRecurrence({ startsOn: '2027-01-01' })).recurrence;
    await generate(first.id, '2027-01-05');
    const fee = await reloadRecurrence(first.id);
    const kept = await endRecurrence(ctx, {
      recurrenceUlid: first.ulid,
      lockVersion: String(fee.lockVersion),
      lastCompetence: '2027-01',
    });
    expect(kept.canceled).toEqual([]);
    expect(kept.kept).toHaveLength(2);
    expect((await entriesOf(first.id)).every((entry) => entry.status === 'open')).toBe(true);

    const second = (await createFinanceRecurrence({ startsOn: '2027-01-01' })).recurrence;
    await generate(second.id, '2027-01-05');
    const fee2 = await reloadRecurrence(second.id);
    const longer = await endRecurrence(ctx, {
      recurrenceUlid: second.ulid,
      lockVersion: String(fee2.lockVersion),
      lastCompetence: '2027-05',
      cancelOpenAfter: 'on',
    });
    expect(longer.entries.map((entry) => entry.competence)).toEqual(['2027-04-01', '2027-05-01']);
    expect((await entriesOf(second.id)).map((entry) => entry.competence)).toHaveLength(5);
    expect(longer.message).toBe('Fee encerrado. A última parcela é a de mai/2027.');
  });

  it('último mês antes do primeiro → 422 com o texto', async () => {
    const ctx = await owner();
    const { recurrence } = await createFinanceRecurrence({ startsOn: '2027-03-01' });
    const error = await expectRejects(
      endRecurrence(ctx, {
        recurrenceUlid: recurrence.ulid,
        lockVersion: String(recurrence.lockVersion),
        lastCompetence: '2027-02',
      }),
      ValidationError,
    );
    expect(error.fieldErrors.lastCompetence).toEqual([
      RECURRENCE_MESSAGES.lastBeforeStart('2027-03-01'),
    ]);
  });
});

describe('avisos de reajuste e de fim (30 dias antes, uma vez só)', () => {
  useInlineMail();

  it('owner e admin recebem notificação e e-mail com o cliente e o mês; gestor não; rodar de novo não repete', async () => {
    const ownerUser = await createUser({ role: RoleName.Owner, email: 'dona@agencia.test' });
    await createUser({ role: RoleName.Admin, email: 'admin@agencia.test' });
    const gestor = await createUser({ role: RoleName.Gestor, email: 'gestor@agencia.test' });
    const client = await createClient({ name: 'Padaria Sol' });
    await attachUserToClient(gestor, client);
    const { recurrence } = await createFinanceRecurrence({
      clientId: client.id,
      startsOn: '2027-01-01',
      adjustmentIndex: 'ipca',
      adjustmentMonth: 3,
      endsOn: '2027-03-01',
    });
    const logger = captureLogger();

    // Antes da janela (30 dias antes de 01/03/2027 = 30/01): nada.
    expect(await sendRecurrenceAlerts({ today: '2027-01-29', logger: logger.logger })).toEqual({
      adjustment: 0,
      end: 0,
      failed: 0,
    });
    expect(await sendRecurrenceAlerts({ today: '2027-02-05', logger: logger.logger })).toEqual({
      adjustment: 1,
      end: 1,
      failed: 0,
    });
    const fee = await reloadRecurrence(recurrence.id);
    expect(fee.adjustmentAlertedFor).toBe('2027-03-01');
    expect(fee.endAlertedFor).toBe('2027-03-01');

    const dona = mailsTo('dona@agencia.test');
    expect(dona.map((mail) => mail.subject).sort()).toEqual([
      'O fee de Padaria Sol termina em mar/2027',
      'Reajuste do fee de Padaria Sol em mar/2027',
    ]);
    expect(mailsTo('admin@agencia.test')).toHaveLength(2);
    expect(mailsTo('gestor@agencia.test')).toEqual([]);
    const rows = await getDb()
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.type, NotificationType.FinanceRecurrenceAlert),
          eq(notifications.notifiableId, ownerUser.id),
        ),
      );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.data).toMatchObject({
      recurrence_ulid: recurrence.ulid,
      client_ulid: client.ulid,
      competence: '2027-03-01',
    });

    expect(await sendRecurrenceAlerts({ today: '2027-02-06', logger: logger.logger })).toEqual({
      adjustment: 0,
      end: 0,
      failed: 0,
    });
    expect(mailsTo('dona@agencia.test')).toHaveLength(2);
  });

  it('duas rotinas ao mesmo tempo mandam cada aviso uma vez; fee encerrado e cliente arquivado não avisam', async () => {
    await createUser({ role: RoleName.Owner, email: 'dona@agencia.test' });
    await createFinanceRecurrence({
      startsOn: '2027-01-01',
      adjustmentIndex: 'igpm',
      adjustmentMonth: 3,
    });
    await createFinanceRecurrence({
      startsOn: '2027-01-01',
      adjustmentIndex: 'igpm',
      adjustmentMonth: 3,
      status: 'ended',
    });
    const archivedClient = await createClient();
    await getDb()
      .update(clients)
      .set({ deletedAt: new Date() })
      .where(eq(clients.id, archivedClient.id));
    await createFinanceRecurrence({
      clientId: archivedClient.id,
      startsOn: '2027-01-01',
      endsOn: '2027-03-01',
    });
    const logger = captureLogger().logger;
    const [a, b] = await Promise.all([
      sendRecurrenceAlerts({ today: '2027-02-05', logger }),
      sendRecurrenceAlerts({ today: '2027-02-05', logger }),
    ]);
    expect((a?.adjustment ?? 0) + (b?.adjustment ?? 0)).toBe(1);
    expect((a?.end ?? 0) + (b?.end ?? 0)).toBe(0);
    expect(mailsTo('dona@agencia.test')).toHaveLength(1);
  });
});
