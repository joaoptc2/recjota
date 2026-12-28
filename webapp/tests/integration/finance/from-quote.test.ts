import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, withTransaction } from '@/server/db/client';
import {
  financeCategories,
  financeEntries,
  financeEvents,
  financeRecurrenceAmounts,
  financeRecurrences,
  quotes,
} from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { ConflictError, ForbiddenError, NotFoundError } from '@/server/lib/errors';
import {
  createContractFromQuote,
  saveContractDraft,
} from '@/server/modules/commercial/actions/contracts';
import { convertLeadToClient } from '@/server/modules/commercial/actions/convert-lead';
import {
  confirmAcceptance,
  openQuoteLink,
  requestAcceptanceCode,
} from '@/server/modules/commercial/public-quote';
import { runFinanceDaily } from '@/server/modules/finance/daily';
import {
  findUnmaterializedQuotes,
  materializeReleasedQuote,
  setInstallmentDueDate,
} from '@/server/modules/finance/from-quote';
import {
  BillingKind,
  FinanceEventType,
  InstallmentDueKind,
  InstallmentKind,
  QuoteStatus,
  RoleName,
} from '@/shared/enums';
import { FROM_QUOTE_MESSAGES } from '@/shared/rules/finance-from-quote';
import { contextFor } from '../../helpers/auth';
import {
  createLead as createLeadRow,
  createQuote,
  createQuoteAcceptance,
  createQuoteVersion,
  createSentQuote,
  TEST_CPF,
  testContratante,
} from '../../helpers/commercial';
import {
  contractWorld,
  sendDraftContract,
  signAsAgency,
  signByLink,
  signersOf,
  termsForm,
  versionRow,
} from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import {
  ANA,
  lastCodeTo,
  pjCodeInput,
  type QuoteWorld,
  quoteWorld,
  sendDraft,
  tokenOf,
} from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Do orçamento liberado ao financeiro (ESPEC-FASES-2-4, D.4, H.5 e G.5.6; passo F4-8): o aceite sem
 * contrato, a última assinatura e a conversão do contato viram os títulos a receber das parcelas da
 * versão aceita e o fee mensal, na mesma transação, sem duplicar (índices únicos parciais); a
 * parcela "na entrega" espera o **Definir vencimento**; a rotina diária é a rede de segurança.
 */

setupTemporaryStorage('rj-fin-from-quote-');

type VersionInput = NonNullable<Parameters<typeof createQuoteVersion>[0]['items']>;
type InstallmentInput = NonNullable<Parameters<typeof createQuoteVersion>[0]['installments']>;

const ONCE_ITEM = { unitPriceCents: 300_000, lineTotalCents: 300_000, billing: BillingKind.Once };

/** Sinal no aceite, parcela 30 dias depois e o saldo "na entrega" (R$ 3.000,00 no total). */
const THREE_PARTS: InstallmentInput = [
  {
    label: 'Sinal',
    kind: InstallmentKind.Sinal,
    amountCents: 100_000,
    dueKind: InstallmentDueKind.OnAcceptance,
    methodHint: 'pix',
  },
  {
    label: 'Parcela 2 de 3',
    kind: InstallmentKind.Parcela,
    amountCents: 100_000,
    dueKind: InstallmentDueKind.DaysAfterAcceptance,
    dueDays: 30,
    methodHint: 'boleto',
  },
  {
    label: 'Saldo na entrega',
    kind: InstallmentKind.Saldo,
    amountCents: 100_000,
    dueKind: InstallmentDueKind.OnDelivery,
    milestoneLabel: 'Entrega das fotos',
    methodHint: 'transferencia',
  },
];

/** Rascunho com os itens e parcelas dados, enviado e aceito por Ana pelo link. */
async function acceptedQuote(
  world: QuoteWorld,
  options: {
    items?: VersionInput;
    installments?: InstallmentInput;
    columns?: Parameters<typeof createQuoteVersion>[0]['columns'];
    contractRequired?: boolean;
    leadId?: number;
  } = {},
) {
  const quote = await createQuote(
    options.leadId === undefined ? { clientId: world.client.id } : { leadId: options.leadId },
  );
  const { version, installments } = await createQuoteVersion({
    quote,
    items: options.items ?? [ONCE_ITEM],
    installments: options.installments ?? THREE_PARTS,
    columns: {
      contratante: testContratante(),
      contractRequired: options.contractRequired ?? false,
      ...options.columns,
    },
  });
  const sent = await sendDraft(world.ownerCtx, { quote, version });
  const token = tokenOf(sent.recipients[0]?.url ?? '');
  const opened = await openQuoteLink(token);
  if (opened.state !== 'open') {
    throw new Error(`Link do orçamento não está aberto: ${opened.state}`);
  }
  const code = await requestAcceptanceCode(token, pjCodeInput(opened.view.contentSha256));
  await confirmAcceptance(token, {
    challengeUlid: code.challengeUlid,
    code: lastCodeTo(ANA.email),
  });
  const [row] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
  if (row === undefined) {
    throw new Error('Orçamento sumiu.');
  }
  return { quote: row, version, installments };
}

async function entriesOfQuote(quoteId: number) {
  return getDb()
    .select()
    .from(financeEntries)
    .where(eq(financeEntries.quoteId, quoteId))
    .orderBy(asc(financeEntries.installmentNumber), asc(financeEntries.id));
}

async function materializedEvents() {
  return getDb()
    .select()
    .from(financeEvents)
    .where(eq(financeEvents.event, FinanceEventType.MaterializedFromQuote));
}

describe('orçamento liberado vira cobrança', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest({
      headers: { 'x-forwarded-for': '198.51.100.7', 'user-agent': 'Mozilla/5.0 (iPhone) Safari' },
    });
  });

  it('aceite sem contrato: um título por parcela com vencimento, na mesma transação; chamar de novo não duplica', async () => {
    const world = await quoteWorld();
    const { quote, version, installments } = await acceptedQuote(world);
    expect(quote.status).toBe(QuoteStatus.Accepted);
    expect(quote.billingReleasedAt).not.toBeNull();

    const entries = await entriesOfQuote(quote.id);
    expect(entries.map((entry) => entry.quoteInstallmentId)).toEqual([
      installments[0]?.id,
      installments[1]?.id,
    ]);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        direction: 'receivable',
        clientId: world.client.id,
        quoteId: quote.id,
        installmentGroup: quote.ulid,
        installmentCount: 3,
        clientVisible: true,
      });
      expect(entry.code).toMatch(/^\d{4}\/\d{4,}$/);
    }
    expect(entries[0]).toMatchObject({ amountCents: 100_000, paymentMethod: 'pix' });
    expect(entries[1]).toMatchObject({ amountCents: 100_000, paymentMethod: 'boleto' });
    expect(entries[0]?.description).toContain('Sinal · Orçamento');
    // O vencimento da parcela 2 é 30 dias depois do aceite (a do sinal, o dia do aceite).
    const sinal = entries[0]?.dueOn ?? '';
    const parcela = new Date(`${entries[1]?.dueOn}T12:00:00Z`).getTime();
    expect(Math.round((parcela - new Date(`${sinal}T12:00:00Z`).getTime()) / 86_400_000)).toBe(30);
    const [category] = await getDb()
      .select()
      .from(financeCategories)
      .where(eq(financeCategories.id, entries[0]?.categoryId ?? 0));
    expect(category?.systemKey).toBe('projeto');

    // Soma das parcelas (com a "na entrega", que espera a data) = total único da versão aceita.
    const pendingSum = installments
      .filter((row) => row.dueKind === InstallmentDueKind.OnDelivery)
      .reduce((sum, row) => sum + row.amountCents, 0);
    expect(entries.reduce((sum, entry) => sum + entry.amountCents, 0) + pendingSum).toBe(
      version.totalOnceCents,
    );
    expect(await materializedEvents()).toHaveLength(2);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const again = await withTransaction((tx) => materializeReleasedQuote(tx, quote.id));
      expect(again).toMatchObject({ status: 'done', entries: [], pending: 1 });
    }
    expect(await entriesOfQuote(quote.id)).toHaveLength(2);
    expect(await materializedEvents()).toHaveLength(2);
    // A "na entrega" não conta como "faltando" para a rede de segurança.
    expect(await findUnmaterializedQuotes()).toEqual([]);
  });

  it('parcela "na entrega": **Definir vencimento** cria o título; de novo é 409; parcela com data, 409; ULID ruim, 404; gestor, 403', async () => {
    const world = await quoteWorld();
    const { quote, installments } = await acceptedQuote(world);
    const saldo = installments[2];
    if (saldo === undefined) throw new Error('parcela ausente');

    const done = await setInstallmentDueDate(world.ownerCtx, {
      quoteInstallmentUlid: saldo.ulid,
      dueOn: '2027-03-15',
    });
    expect(done.entry).toMatchObject({
      quoteInstallmentId: saldo.id,
      amountCents: 100_000,
      dueOn: '2027-03-15',
      competence: '2027-03-01',
      installmentNumber: 3,
      installmentCount: 3,
      installmentGroup: quote.ulid,
      paymentMethod: 'transfer',
      createdBy: world.owner.id,
    });
    expect(done.message).toBe(FROM_QUOTE_MESSAGES.dueDateSet(done.entry.code));
    expect(await entriesOfQuote(quote.id)).toHaveLength(3);

    await expect(
      setInstallmentDueDate(world.ownerCtx, {
        quoteInstallmentUlid: saldo.ulid,
        dueOn: '2027-04-01',
      }),
    ).rejects.toThrow(new ConflictError(FROM_QUOTE_MESSAGES.alreadySet));
    await expect(
      setInstallmentDueDate(world.ownerCtx, {
        quoteInstallmentUlid: installments[0]?.ulid,
        dueOn: '2027-04-01',
      }),
    ).rejects.toThrow(new ConflictError(FROM_QUOTE_MESSAGES.notOnDelivery));
    await expect(
      setInstallmentDueDate(world.ownerCtx, {
        quoteInstallmentUlid: 'nao-e-ulid',
        dueOn: '2027-04-01',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      setInstallmentDueDate(world.ownerCtx, {
        quoteInstallmentUlid: '01JZZZZZZZZZZZZZZZZZZZZZZZ',
        dueOn: '2027-04-01',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);

    const gestor = await createUser({ role: RoleName.Gestor, clients: [world.client] });
    await expect(
      setInstallmentDueDate(await contextFor(gestor), {
        quoteInstallmentUlid: saldo.ulid,
        dueOn: '2027-04-01',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(await entriesOfQuote(quote.id)).toHaveLength(3);
  });

  it('fee mensal com contrato: começa no início do contrato (terms.deadlines.startDate), com os degraus dos itens com prazo', async () => {
    const world = await contractWorld();
    const { quote } = await acceptedQuote(world, {
      contractRequired: true,
      items: [
        ONCE_ITEM,
        {
          name: 'Gestão de redes',
          unitPriceCents: 200_000,
          lineTotalCents: 200_000,
          billing: BillingKind.Monthly,
          months: null,
        },
        {
          name: 'Impulsionamento',
          unitPriceCents: 50_000,
          lineTotalCents: 50_000,
          billing: BillingKind.Monthly,
          months: 3,
        },
      ],
      installments: [
        {
          label: 'À vista na aprovação',
          kind: InstallmentKind.Parcela,
          amountCents: 300_000,
          dueKind: InstallmentDueKind.OnAcceptance,
        },
      ],
      columns: {
        subtotalCents: 300_000,
        totalOnceCents: 300_000,
        totalMonthlyCents: 250_000,
        monthlyDueDay: 5,
      },
    });
    // Contrato exigido: o aceite ainda não libera a cobrança.
    expect(quote.billingReleasedAt).toBeNull();
    expect(await entriesOfQuote(quote.id)).toEqual([]);

    const created = await createContractFromQuote(world.ownerCtx, { quoteUlid: quote.ulid });
    const version = await versionRow(created.versionUlid);
    const [, contratante] = await signersOf(version.id);
    const startDate = '2030-02-01';
    await saveContractDraft(world.ownerCtx, {
      contractUlid: created.contractUlid,
      versionUlid: created.versionUlid,
      lockVersion: version.lockVersion,
      terms: termsForm({
        ...version.terms,
        deadlines: { ...version.terms.deadlines, startDate },
      }),
      specialConditions: null,
      signers: {
        contratante: {
          name: contratante?.name ?? ANA.name,
          document: TEST_CPF,
          roleTitle: contratante?.roleTitle ?? 'Sócia-administradora',
          email: ANA.email,
        },
      },
    });
    await sendDraftContract(world, created);
    const agency = await signAsAgency(world, created.contractUlid);
    // Antes da última assinatura, nada.
    expect(await entriesOfQuote(quote.id)).toEqual([]);
    await signByLink(agency.token);

    const [released] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(released?.billingReleasedAt).not.toBeNull();
    const [recurrence] = await getDb()
      .select()
      .from(financeRecurrences)
      .where(eq(financeRecurrences.quoteId, quote.id));
    expect(recurrence).toMatchObject({
      clientId: world.client.id,
      startsOn: startDate,
      endsOn: null,
      dueDay: 5,
      status: 'active',
    });
    const amounts = await getDb()
      .select()
      .from(financeRecurrenceAmounts)
      .where(eq(financeRecurrenceAmounts.recurrenceId, recurrence?.id ?? 0))
      .orderBy(asc(financeRecurrenceAmounts.validFrom));
    expect(amounts.map((row) => [row.validFrom, row.amountCents])).toEqual([
      [startDate, 250_000],
      ['2030-05-01', 200_000],
    ]);
    // O título da parcela única nasce com a data da assinatura (nunca antes dela).
    const once = (await entriesOfQuote(quote.id)).filter((entry) => entry.recurrenceId === null);
    expect(once).toHaveLength(1);
    expect(once[0]?.amountCents).toBe(300_000);

    // De novo: nem fee nem título a mais.
    const again = await withTransaction((tx) => materializeReleasedQuote(tx, quote.id));
    expect(again).toMatchObject({ status: 'done', entries: [], recurrenceCreated: false });
    expect(
      await getDb()
        .select()
        .from(financeRecurrences)
        .where(eq(financeRecurrences.quoteId, quote.id)),
    ).toHaveLength(1);
  });

  it('orçamento de contato: o aceite libera, mas a cobrança só nasce na conversão em cliente', async () => {
    const world = await quoteWorld();
    const lead = await createLeadRow({ organizationName: 'Clínica Sol' });
    const { quote } = await acceptedQuote(world, { leadId: lead.id });
    expect(quote.clientId).toBeNull();
    expect(quote.billingReleasedAt).not.toBeNull();
    expect(await entriesOfQuote(quote.id)).toEqual([]);
    const skipped = await withTransaction((tx) => materializeReleasedQuote(tx, quote.id));
    expect(skipped).toEqual({ status: 'skipped', reason: 'without_client' });

    const { client } = await convertLeadToClient(world.ownerCtx, {
      leadUlid: lead.ulid,
      mode: 'create',
      name: 'Clínica Sol',
      document: TEST_CPF,
      timezone: 'America/Recife',
      lockVersion: lead.lockVersion,
    });
    const entries = await entriesOfQuote(quote.id);
    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.clientId === client.id)).toBe(true);
    expect(entries[0]?.createdBy).toBe(world.owner.id);
  });

  it('rede de segurança: a rotina diária materializa o orçamento liberado que ficou sem título, uma vez só', async () => {
    const world = await quoteWorld();
    const sent = await createSentQuote({
      clientId: world.client.id,
      items: [ONCE_ITEM],
      installments: [
        {
          label: 'À vista na aprovação',
          amountCents: 300_000,
          dueKind: InstallmentDueKind.OnAcceptance,
        },
      ],
    });
    await createQuoteAcceptance({ quote: sent.quote, version: sent.version });
    await getDb()
      .update(quotes)
      .set({ billingReleasedAt: new Date(), billingReleasedReason: 'accepted_without_contract' })
      .where(eq(quotes.id, sent.quote.id));
    expect(await findUnmaterializedQuotes()).toEqual([
      { id: sent.quote.id, ulid: sent.quote.ulid },
    ]);

    const first = await runFinanceDaily({ logger: captureLogger().logger });
    expect(first).toMatchObject({ ran: true, materialized: 1 });
    expect(first.ran && first.summary).toContain('1 orçamento liberado virou cobrança');
    const entries = await entriesOfQuote(sent.quote.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ amountCents: 300_000, installmentGroup: null });
    const [event] = await materializedEvents();
    expect(event?.source).toBe('rotina');

    const second = await runFinanceDaily({ logger: captureLogger().logger });
    expect(second).toMatchObject({ ran: true, materialized: 0 });
    expect(await entriesOfQuote(sent.quote.id)).toHaveLength(1);
  });

  it('sem liberação ou cancelado depois do aceite: não vira cobrança', async () => {
    const world = await quoteWorld();
    const sent = await createSentQuote({ clientId: world.client.id });
    expect(await withTransaction((tx) => materializeReleasedQuote(tx, sent.quote.id))).toEqual({
      status: 'skipped',
      reason: 'not_released',
    });
    await createQuoteAcceptance({ quote: sent.quote, version: sent.version });
    await getDb()
      .update(quotes)
      .set({
        status: QuoteStatus.Canceled,
        billingReleasedAt: new Date(),
        billingReleasedReason: 'accepted_without_contract',
      })
      .where(eq(quotes.id, sent.quote.id));
    expect(await withTransaction((tx) => materializeReleasedQuote(tx, sent.quote.id))).toEqual({
      status: 'skipped',
      reason: 'canceled',
    });
    expect(await entriesOfQuote(sent.quote.id)).toEqual([]);
  });
});
