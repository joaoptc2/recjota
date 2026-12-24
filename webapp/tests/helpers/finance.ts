import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  financeAccounts,
  financeCategories,
  financeChargeLinks,
  financeClientProfiles,
  financeCollectionEvents,
  financeEntries,
  financeEvents,
  financeFiles,
  financeInvoices,
  financePayments,
  financeRecurrenceAmounts,
  financeRecurrences,
} from '@/server/db/schema';
import { ensureFinanceDefaults } from '@/server/modules/finance/defaults';
import {
  FinanceAccountKind,
  FinanceChargeChannel,
  FinanceCollectionKind,
  FinanceCollectionOutcome,
  FinanceDirection,
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventSource,
  FinanceEventType,
  FinanceFileKind,
  FinancePaymentMethod,
} from '@/shared/enums';
import { formatDocumentNumber } from '@/shared/rules/document-number';
import {
  createClient,
  type FactoryOptions,
  hashToken,
  nextSequence,
  randomAlphanumeric,
} from './factories';

/**
 * Fábricas do financeiro (ESPEC-FASES-2-4, H.11; passo F4-2): gravam direto no banco de teste (ou no
 * `db` de `options`), como as de `factories.ts`, e devolvem as linhas. As categorias vêm de
 * `ensureFinanceDefaults` (a mesma função da primeira abertura do financeiro). Colunas internas
 * (código, `paid_cents`, situação) podem ser passadas, como nas factories do Laravel.
 *
 *   const entry = await createFinanceEntry({ clientId: client.id });          // a receber 2026/1xxx
 *   const account = await createFinanceAccount();
 *   const payment = await createFinancePayment({ entry, account });           // quita o título
 *   const bill = await createFinanceEntry({ direction: 'payable' });          // a pagar da agência
 */

export type FinanceAccountRow = typeof financeAccounts.$inferSelect;
export type FinanceCategoryRow = typeof financeCategories.$inferSelect;
export type FinanceClientProfileRow = typeof financeClientProfiles.$inferSelect;
export type FinanceRecurrenceRow = typeof financeRecurrences.$inferSelect;
export type FinanceRecurrenceAmountRow = typeof financeRecurrenceAmounts.$inferSelect;
export type FinanceEntryRow = typeof financeEntries.$inferSelect;
export type FinancePaymentRow = typeof financePayments.$inferSelect;
export type FinanceInvoiceRow = typeof financeInvoices.$inferSelect;
export type FinanceFileRow = typeof financeFiles.$inferSelect;
export type FinanceChargeLinkRow = typeof financeChargeLinks.$inferSelect;
export type FinanceCollectionEventRow = typeof financeCollectionEvents.$inferSelect;
export type FinanceEventRow = typeof financeEvents.$inferSelect;

function database(options?: FactoryOptions): DbOrTx {
  return options?.db ?? getDb();
}

function first<T>(rows: T[], what: string): T {
  const [row] = rows;
  if (row === undefined) {
    throw new Error(`A factory não conseguiu gravar ${what}.`);
  }
  return row;
}

/** Ano fixo dos códigos das fábricas (o caso de uso usa o ano de Recife em `clock_timestamp()`). */
export const FACTORY_CODE_YEAR = 2026;

/** A categoria-modelo pelo `system_key` (cria as categorias padrão antes, se faltarem). */
export async function financeCategory(
  systemKey = 'producao_foto',
  options?: FactoryOptions,
): Promise<FinanceCategoryRow> {
  const db = database(options);
  await ensureFinanceDefaults(db);
  return first(
    await db.select().from(financeCategories).where(eq(financeCategories.systemKey, systemKey)),
    `a categoria ${systemKey}`,
  );
}

export async function createFinanceAccount(
  attrs: Partial<typeof financeAccounts.$inferInsert> = {},
  options?: FactoryOptions,
): Promise<FinanceAccountRow> {
  const kind = attrs.kind ?? FinanceAccountKind.Bank;
  return first(
    await database(options)
      .insert(financeAccounts)
      .values({
        name: `Itaú PJ ${nextSequence()}`,
        kind,
        bankName: kind === FinanceAccountKind.Bank ? 'Itaú' : null,
        ...(kind === FinanceAccountKind.Card ? { cardClosingDay: 3, cardDueDay: 10 } : {}),
        ...attrs,
      })
      .returning(),
    'conta',
  );
}

export async function createFinanceClientProfile(
  attrs: Partial<typeof financeClientProfiles.$inferInsert> & { clientId: number },
  options?: FactoryOptions,
): Promise<FinanceClientProfileRow> {
  return first(
    await database(options)
      .insert(financeClientProfiles)
      .values({
        contactName: 'Ana Souza',
        contactEmail: `financeiro-${nextSequence()}@clinica.test`,
        contactPhone: '5581999990000',
        ...attrs,
      })
      .returning(),
    'perfil de cobrança',
  );
}

export type FinanceEntryAttrs = Partial<typeof financeEntries.$inferInsert>;

/**
 * Título. Padrão: a receber de um cliente novo, "2026/1xxx", competência jan/2027, vence em
 * 10/01/2027, R$ 1.500,00, em aberto. Com `direction: 'payable'`: a pagar da agência (sem código
 * nem cliente, categoria Freelancer).
 */
export async function createFinanceEntry(
  attrs: FinanceEntryAttrs = {},
  options?: FactoryOptions,
): Promise<FinanceEntryRow> {
  const direction = attrs.direction ?? FinanceDirection.Receivable;
  const receivable = direction === FinanceDirection.Receivable;
  const clientId =
    attrs.clientId !== undefined
      ? attrs.clientId
      : receivable
        ? (await createClient({}, options)).id
        : null;
  const category =
    attrs.categoryId === undefined
      ? await financeCategory(receivable ? 'producao_foto' : 'freelancer', options)
      : null;
  const seq = 1000 + nextSequence();
  return first(
    await database(options)
      .insert(financeEntries)
      .values({
        direction,
        status: FinanceEntryStatus.Open,
        ...(receivable
          ? {
              codeYear: FACTORY_CODE_YEAR,
              codeSeq: seq,
              code: formatDocumentNumber('receivable', FACTORY_CODE_YEAR, seq),
            }
          : { counterpartyName: 'Fotógrafo parceiro' }),
        categoryId: category?.id ?? 0,
        competence: '2027-01-01',
        dueOn: '2027-01-10',
        description: receivable ? 'Gestão de redes — jan/2027' : 'Diária do fotógrafo',
        amountCents: 150_000,
        ...attrs,
        clientId,
      })
      .returning(),
    'título',
  );
}

/**
 * Recebimento (ou pagamento) do título. Padrão: o saldo inteiro, Pix, na conta dada (ou numa nova),
 * em 08/01/2027. Com `settle` (padrão), soma `paid_cents`, grava `paid_on` e a situação no título,
 * como o `registerPayment` faz.
 */
export async function createFinancePayment(
  attrs: {
    entry: Pick<FinanceEntryRow, 'id' | 'amountCents' | 'paidCents'>;
    account?: Pick<FinanceAccountRow, 'id'>;
    principalCents?: number;
    settle?: boolean;
    columns?: Partial<typeof financePayments.$inferInsert>;
  },
  options?: FactoryOptions,
): Promise<FinancePaymentRow> {
  const db = database(options);
  const account = attrs.account ?? (await createFinanceAccount({}, options));
  const principal = attrs.principalCents ?? attrs.entry.amountCents - attrs.entry.paidCents;
  const chargesCents = attrs.columns?.chargesCents ?? 0;
  const discountCents = attrs.columns?.discountCents ?? 0;
  const payment = first(
    await db
      .insert(financePayments)
      .values({
        entryId: attrs.entry.id,
        accountId: account.id,
        paidOn: '2027-01-08',
        principalCents: principal,
        cashCents: principal + chargesCents - discountCents,
        method: FinancePaymentMethod.Pix,
        idempotencyKey: randomUUID(),
        ...attrs.columns,
      })
      .returning(),
    'recebimento',
  );
  if (attrs.settle ?? true) {
    await db
      .update(financeEntries)
      .set({
        paidCents: sql`${financeEntries.paidCents} + ${principal}`,
        paidOn: payment.paidOn,
        status: sql`case when ${financeEntries.paidCents} + ${principal} >= ${financeEntries.amountCents} then 'paid' else 'open' end`,
      })
      .where(eq(financeEntries.id, attrs.entry.id));
  }
  return payment;
}

/** Fee mensal com a primeira linha de valor (R$ 3.000,00 desde o início). Sem cliente, cria um. */
export async function createFinanceRecurrence(
  attrs: Partial<typeof financeRecurrences.$inferInsert> & { amountCents?: number } = {},
  options?: FactoryOptions,
): Promise<{ recurrence: FinanceRecurrenceRow; amount: FinanceRecurrenceAmountRow }> {
  const db = database(options);
  const { amountCents, ...columns } = attrs;
  const clientId = columns.clientId ?? (await createClient({}, options)).id;
  const categoryId = columns.categoryId ?? (await financeCategory('fee_mensal', options)).id;
  const startsOn = columns.startsOn ?? '2027-01-01';
  const recurrence = first(
    await db
      .insert(financeRecurrences)
      .values({
        description: 'Gestão de redes',
        dueDay: 10,
        startsOn,
        nextCompetence: startsOn,
        ...columns,
        clientId,
        categoryId,
      })
      .returning(),
    'fee mensal',
  );
  const amount = first(
    await db
      .insert(financeRecurrenceAmounts)
      .values({
        recurrenceId: recurrence.id,
        validFrom: startsOn,
        amountCents: amountCents ?? 300_000,
      })
      .returning(),
    'valor do fee',
  );
  return { recurrence, amount };
}

/** Nota fiscal emitida (número único entre as emitidas). Sem cliente, cria um. */
export async function createFinanceInvoice(
  attrs: Partial<typeof financeInvoices.$inferInsert> = {},
  options?: FactoryOptions,
): Promise<FinanceInvoiceRow> {
  const clientId =
    attrs.clientId !== undefined ? attrs.clientId : (await createClient({}, options)).id;
  return first(
    await database(options)
      .insert(financeInvoices)
      .values({
        number: String(100 + nextSequence()),
        issuedOn: '2027-01-08',
        amountCents: 150_000,
        ...attrs,
        clientId,
      })
      .returning(),
    'nota fiscal',
  );
}

/** Arquivo de um título (`entry`) ou de uma nota (`invoice`), só a linha (sem arquivo no disco). */
export async function createFinanceFile(
  attrs: {
    entry?: Pick<FinanceEntryRow, 'id' | 'clientId'>;
    invoice?: Pick<FinanceInvoiceRow, 'id' | 'clientId'>;
    columns?: Partial<typeof financeFiles.$inferInsert>;
  },
  options?: FactoryOptions,
): Promise<FinanceFileRow> {
  const n = nextSequence();
  const kind = attrs.invoice !== undefined ? FinanceFileKind.InvoicePdf : FinanceFileKind.Receipt;
  const clientId = attrs.entry?.clientId ?? attrs.invoice?.clientId ?? null;
  return first(
    await database(options)
      .insert(financeFiles)
      .values({
        entryId: attrs.entry?.id ?? null,
        invoiceId: attrs.invoice?.id ?? null,
        clientId,
        kind,
        path:
          clientId === null
            ? `agencia/financeiro/2027/arquivo-${n}.pdf`
            : `clients/${clientId}/financeiro/arquivo-${n}.pdf`,
        originalName: `comprovante-${n}.pdf`,
        mimeType: 'application/pdf',
        sizeBytes: 2048,
        sha256: hashToken(`arquivo-${n}`),
        visibleToClient: FinanceFileKind.visibleToClientByDefault(kind),
        ...attrs.columns,
      })
      .returning(),
    'arquivo do financeiro',
  );
}

/** Link de cobrança do título (só o SHA-256 do token vai ao banco). Devolve o token em claro. */
export async function createFinanceChargeLink(
  attrs: {
    entry: Pick<FinanceEntryRow, 'id' | 'clientId'>;
    columns?: Partial<typeof financeChargeLinks.$inferInsert>;
  },
  options?: FactoryOptions,
): Promise<{ link: FinanceChargeLinkRow; token: string }> {
  if (attrs.entry.clientId === null) {
    throw new Error('O link de cobrança é de um título a receber com cliente.');
  }
  const token = randomAlphanumeric(64);
  const link = first(
    await database(options)
      .insert(financeChargeLinks)
      .values({
        tokenHash: hashToken(token),
        clientId: attrs.entry.clientId,
        entryId: attrs.entry.id,
        channel: FinanceChargeChannel.Whatsapp,
        expiresAt: new Date(Date.now() + 60 * 86_400_000),
        ...attrs.columns,
      })
      .returning(),
    'link de cobrança',
  );
  return { link, token };
}

/** Registro do histórico de cobrança (padrão: contato registrado). */
export async function createFinanceCollectionEvent(
  attrs: {
    entry: Pick<FinanceEntryRow, 'id' | 'clientId'>;
    columns?: Partial<typeof financeCollectionEvents.$inferInsert>;
  },
  options?: FactoryOptions,
): Promise<FinanceCollectionEventRow> {
  if (attrs.entry.clientId === null) {
    throw new Error('O histórico de cobrança é de um título a receber com cliente.');
  }
  return first(
    await database(options)
      .insert(financeCollectionEvents)
      .values({
        entryId: attrs.entry.id,
        clientId: attrs.entry.clientId,
        kind: FinanceCollectionKind.Note,
        outcome: FinanceCollectionOutcome.Recorded,
        message: 'Liguei e ela pediu o link de novo.',
        ...attrs.columns,
      })
      .returning(),
    'registro de cobrança',
  );
}

/** Lembrete por e-mail já reivindicado (a chave única é `(título, offset, vencimento da etapa)`). */
export function reminderEventColumns(
  offsetDays: number,
  stageDueOn = '2027-01-10',
): Partial<typeof financeCollectionEvents.$inferInsert> {
  return {
    kind: FinanceCollectionKind.ReminderEmail,
    outcome: FinanceCollectionOutcome.Queued,
    offsetDays,
    stageDueOn,
    message: null,
  };
}

/** Linha do histórico só de inclusão (padrão: título criado pelo painel). */
export async function createFinanceEvent(
  attrs: Partial<typeof financeEvents.$inferInsert> = {},
  options?: FactoryOptions,
): Promise<FinanceEventRow> {
  return first(
    await database(options)
      .insert(financeEvents)
      .values({
        entity: FinanceEventEntity.Entry,
        entityUlid: `01JTESTEFINANCEIRO${String(nextSequence()).padStart(8, '0')}`,
        event: FinanceEventType.Created,
        actorLabel: 'Equipe',
        source: FinanceEventSource.Painel,
        after: { amountCents: 150_000, status: 'open' },
        ...attrs,
      })
      .returning(),
    'evento do financeiro',
  );
}

/** Relê o título (para conferir o efeito de um trigger ou de um recebimento). */
export async function reloadFinanceEntry(id: number, options?: FactoryOptions) {
  return first(
    await database(options).select().from(financeEntries).where(eq(financeEntries.id, id)),
    'título relido',
  );
}
