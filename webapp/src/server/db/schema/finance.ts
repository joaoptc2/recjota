import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { FinanceAccountKind } from '../../../shared/enums/finance-account-kind';
import { FinanceAdjustmentIndex } from '../../../shared/enums/finance-adjustment-index';
import { FinanceCategoryKind } from '../../../shared/enums/finance-category-kind';
import { FinanceChargeChannel } from '../../../shared/enums/finance-charge-channel';
import { FinanceChargeLinkRevokedReason } from '../../../shared/enums/finance-charge-link-revoked-reason';
import { FinanceCollectionKind } from '../../../shared/enums/finance-collection-kind';
import { FinanceCollectionOutcome } from '../../../shared/enums/finance-collection-outcome';
import { FinanceDirection } from '../../../shared/enums/finance-direction';
import { FinanceEntryStatus } from '../../../shared/enums/finance-entry-status';
import { FinanceEventEntity } from '../../../shared/enums/finance-event-entity';
import { FinanceEventSource } from '../../../shared/enums/finance-event-source';
import { FinanceEventType } from '../../../shared/enums/finance-event-type';
import { FinanceFileKind } from '../../../shared/enums/finance-file-kind';
import { FinanceInvoiceStatus } from '../../../shared/enums/finance-invoice-status';
import { FinancePaymentMethod } from '../../../shared/enums/finance-payment-method';
import { FinanceRecurrenceStatus } from '../../../shared/enums/finance-recurrence-status';
import {
  bigintRef,
  createdAtOnly,
  enumCheck,
  lockVersionColumn,
  primaryId,
  timestamps,
  timestamptz,
  ulidColumn,
} from './_helpers';
import { clients } from './clients';
import { quoteInstallments, quotes } from './commercial';
import { galleries, gallerySubmissions } from './galleries';
import { users } from './users';

/**
 * Financeiro: contas, categorias, fees, títulos a receber e a pagar, recebimentos, notas,
 * arquivos, cobrança e o histórico (ESPEC-FASES-2-4, Parte H, H.3; passo F4-2). Doze tabelas só do
 * webapp (o Laravel não tem; `document_sequences` é da Fase 3 e é usada com o escopo
 * `receivable`). Regras de A.3: dinheiro em centavos `bigint` (teto de R$ 9.999.999,99 por
 * título), data de calendário como texto `AAAA-MM-DD` no calendário de Recife, competência sempre
 * o dia 1; enum é `text` + `enumCheck`; todo CHECK que não é de enum tem nome
 * `<tabela>_<regra>_check` e está em `INTEGRITY_CHECKS` (`tests/integration/db/schema.test.ts`).
 *
 * Os triggers (H.3.2) são escritos à mão no fim de `drizzle/0010_financeiro.sql` (o snapshot do
 * drizzle não registra trigger): `recjota_bump_lock_version` em `finance_accounts` e
 * `finance_recurrences`; `finance_entries_bump_lock_version` no título (a escrita da cobrança,
 * que o pagador faz no "Já paguei", não soma: A.3, item 8); `finance_payments_guard` (o
 * recebimento só muda pelo estorno, e nunca sai); e `finance_events` só de inclusão, com
 * `recjota_forbid_update()` e `recjota_forbid_delete()` (Fase 3). Desde `0012_f416_lgpd_texto_livre`
 * os dois guardas têm uma porta estreita para a exclusão LGPD, com a marca transacional
 * `recjota.finance_erase_client`: do recebimento de título anonimizado saem a observação e o texto
 * do motivo do estorno; do histórico daquele cliente, o `client_ulid`, o `reason` e o nome de quem
 * avisou pelo portal (`finance_events_guard()`). Quem põe a marca, desde a 0014 (histórico) e a
 * 0015 (títulos e recebimentos), são as funções do dono chamadas no DELETE do cliente
 * (`finance_erase_client_events`, `finance_erase_client_entries`), não o app; a porta do recebimento
 * exige também o dono da tabela no comando (0015), e o papel do app não tem UPDATE no histórico. No
 * título, `finance_entries_anonymization_guard` (0015: `anonymized_at` só pelo dono, e para sempre)
 * e `finance_entries_client_guard` (0016: o título com recebimento ou nota não troca direto de um
 * cliente para outro; a rota pelo cliente nulo não é recusada, PENDENCIAS VVV-01).
 * O `P0001` não é traduzido: todo caso de uso recusa antes, com 409 e texto.
 *
 * Retenção fiscal (H.9): o título e a nota não cascateiam com o cliente (`client_id` vira nulo, e
 * o CHECK `finance_entries_client_check` obriga a exclusão LGPD a anonimizar o a receber antes);
 * os recebimentos ficam presos ao título (`restrict`). Perfil, fees, links e histórico de cobrança
 * cascateiam. `finance_events` não tem `client_id` (guarda só o `client_ulid`).
 */

/** Campos financeiros guardados no histórico (valores, datas, situação, código, conta, categoria). */
export type FinanceEventSnapshot = Record<string, string | number | boolean | null>;

// ---------------------------------------------------------------------------
// 1. Contas (da agência)

export const financeAccounts = pgTable(
  'finance_accounts',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    /** "Itaú PJ" (1 a 60). */
    name: text('name').notNull(),
    kind: text('kind', { enum: FinanceAccountKind.values }).notNull(),
    /** Desmarcado tira a conta do saldo e da projeção (conta pessoal que recebeu de cliente). */
    isBusiness: boolean('is_business').notNull().default(true),
    bankName: text('bank_name'),
    /** Saldo em `opening_balance_on` (pode ser negativo); os dois juntos ou nenhum. */
    openingBalanceCents: bigint('opening_balance_cents', { mode: 'number' }),
    openingBalanceOn: date('opening_balance_on', { mode: 'string' }),
    /** Só no cartão (e obrigatórios nele): a despesa vence na fatura. */
    cardClosingDay: smallint('card_closing_day'),
    cardDueDay: smallint('card_due_day'),
    archivedAt: timestamptz('archived_at'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    lockVersion: lockVersionColumn(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('finance_accounts_name_unique')
      .on(sql`lower(${t.name})`)
      .where(sql`archived_at is null`),
    index('finance_accounts_created_by_index').on(t.createdBy),
    enumCheck('finance_accounts', t.kind, FinanceAccountKind.values),
    check(
      'finance_accounts_opening_balance_pair_check',
      sql`(${t.openingBalanceCents} is null) = (${t.openingBalanceOn} is null)`,
    ),
    check(
      'finance_accounts_card_days_check',
      sql`case when ${t.kind} = 'card' then ${t.cardClosingDay} between 1 and 31 and ${t.cardDueDay} between 1 and 31 else ${t.cardClosingDay} is null and ${t.cardDueDay} is null end`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Categorias (da agência; as de sistema nascem de `ensureFinanceDefaults` e só renomeiam)

export const financeCategories = pgTable(
  'finance_categories',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    name: text('name').notNull(),
    kind: text('kind', { enum: FinanceCategoryKind.values }).notNull(),
    /** `fee_mensal`, `freelancer`…: nulo na categoria criada pela agência. */
    systemKey: text('system_key'),
    archivedAt: timestamptz('archived_at'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('finance_categories_system_key_unique')
      .on(t.systemKey)
      .where(sql`system_key is not null`),
    uniqueIndex('finance_categories_kind_name_unique').on(t.kind, sql`lower(${t.name})`),
    enumCheck('finance_categories', t.kind, FinanceCategoryKind.values),
  ],
);

// ---------------------------------------------------------------------------
// 3. Perfil de cobrança do cliente (razão social e documento vêm de `clients`)

export const financeClientProfiles = pgTable('finance_client_profiles', {
  id: primaryId(),
  clientId: bigintRef('client_id')
    .notNull()
    .unique()
    .references(() => clients.id, { onDelete: 'cascade' }),
  contactName: text('contact_name'),
  /** Em minúsculas. */
  contactEmail: text('contact_email'),
  /** Só dígitos, com DDI (`normalizeWhatsAppPhone`). */
  contactPhone: text('contact_phone'),
  remindersEnabled: boolean('reminders_enabled').notNull().default(true),
  receiptEmailEnabled: boolean('receipt_email_enabled').notNull().default(true),
  ...timestamps(),
});

// ---------------------------------------------------------------------------
// 4. Fee mensal (gerador dos títulos do mês)

export const financeRecurrences = pgTable(
  'finance_recurrences',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    description: text('description').notNull(),
    categoryId: bigintRef('category_id')
      .notNull()
      .references(() => financeCategories.id, { onDelete: 'restrict' }),
    accountId: bigintRef('account_id').references(() => financeAccounts.id, {
      onDelete: 'set null',
    }),
    /** 1 a 31; 31 = último dia do mês. */
    dueDay: smallint('due_day').notNull(),
    /** 0 = vence no mês do serviço; 1 = no mês seguinte. */
    dueMonthOffset: smallint('due_month_offset').notNull().default(0),
    /** Primeiro e último mês (dia 1). */
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }),
    /** Cursor do gerador: a próxima competência a gerar (dia 1). */
    nextCompetence: date('next_competence', { mode: 'string' }).notNull(),
    monthsAhead: smallint('months_ahead').notNull().default(2),
    /** Mês do reajuste (1 a 12), com o índice. */
    adjustmentMonth: smallint('adjustment_month'),
    adjustmentIndex: text('adjustment_index', { enum: FinanceAdjustmentIndex.values })
      .notNull()
      .default(FinanceAdjustmentIndex.None),
    /** Reivindicação dos avisos de 30 dias (a competência avisada). */
    adjustmentAlertedFor: date('adjustment_alerted_for', { mode: 'string' }),
    endAlertedFor: date('end_alerted_for', { mode: 'string' }),
    paymentMethod: text('payment_method', { enum: FinancePaymentMethod.values })
      .notNull()
      .default(FinancePaymentMethod.Pix),
    status: text('status', { enum: FinanceRecurrenceStatus.values })
      .notNull()
      .default(FinanceRecurrenceStatus.Active),
    /** O fee de um orçamento aceito (F4-8): um só por orçamento. */
    quoteId: bigintRef('quote_id').references(() => quotes.id, { onDelete: 'set null' }),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    lockVersion: lockVersionColumn(),
    ...timestamps(),
  },
  (t) => [
    index('finance_recurrences_status_next_competence_index').on(t.status, t.nextCompetence),
    index('finance_recurrences_client_id_index').on(t.clientId),
    index('finance_recurrences_category_id_index').on(t.categoryId),
    index('finance_recurrences_account_id_index').on(t.accountId),
    index('finance_recurrences_quote_id_index').on(t.quoteId),
    uniqueIndex('finance_recurrences_quote_id_unique')
      .on(t.quoteId)
      .where(sql`quote_id is not null`),
    index('finance_recurrences_created_by_index').on(t.createdBy),
    enumCheck('finance_recurrences', t.adjustmentIndex, FinanceAdjustmentIndex.values),
    enumCheck('finance_recurrences', t.paymentMethod, FinancePaymentMethod.values),
    enumCheck('finance_recurrences', t.status, FinanceRecurrenceStatus.values),
    check('finance_recurrences_due_day_range_check', sql`${t.dueDay} between 1 and 31`),
    check('finance_recurrences_month_offset_range_check', sql`${t.dueMonthOffset} between 0 and 1`),
    check(
      'finance_recurrences_dates_check',
      sql`extract(day from ${t.startsOn}) = 1 and extract(day from ${t.nextCompetence}) = 1 and ${t.nextCompetence} >= ${t.startsOn} and (${t.endsOn} is null or (extract(day from ${t.endsOn}) = 1 and ${t.endsOn} >= ${t.startsOn}))`,
    ),
    check('finance_recurrences_months_ahead_range_check', sql`${t.monthsAhead} between 0 and 6`),
  ],
);

// ---------------------------------------------------------------------------
// 5. Valores do fee (histórico do reajuste)

export const financeRecurrenceAmounts = pgTable(
  'finance_recurrence_amounts',
  {
    id: primaryId(),
    recurrenceId: bigintRef('recurrence_id')
      .notNull()
      .references(() => financeRecurrences.id, { onDelete: 'cascade' }),
    /** Dia 1: o valor de uma competência é o da linha com o maior `valid_from` ≤ competência. */
    validFrom: date('valid_from', { mode: 'string' }).notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    reason: text('reason'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...createdAtOnly(),
  },
  (t) => [
    uniqueIndex('finance_recurrence_amounts_recurrence_id_valid_from_unique').on(
      t.recurrenceId,
      t.validFrom,
    ),
    index('finance_recurrence_amounts_created_by_index').on(t.createdBy),
    check('finance_recurrence_amounts_positive_check', sql`${t.amountCents} > 0`),
  ],
);

// ---------------------------------------------------------------------------
// 6. Notas fiscais registradas (NFS-e do Emissor Nacional; o webapp não emite)

export const financeInvoices = pgTable(
  'finance_invoices',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    /** Nulo depois da exclusão LGPD (a nota fica, anonimizada, por 5 anos). */
    clientId: bigintRef('client_id').references(() => clients.id, { onDelete: 'set null' }),
    /** Número da NFS-e (1 a 30). */
    number: text('number').notNull(),
    /** Chave de acesso da NFS-e. */
    accessKey: text('access_key'),
    /** Link de consulta (`https:`). */
    verificationUrl: text('verification_url'),
    issuedOn: date('issued_on', { mode: 'string' }).notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    taxesNote: text('taxes_note'),
    status: text('status', { enum: FinanceInvoiceStatus.values })
      .notNull()
      .default(FinanceInvoiceStatus.Issued),
    canceledAt: timestamptz('canceled_at'),
    cancelReason: text('cancel_reason'),
    visibleToClient: boolean('visible_to_client').notNull().default(true),
    recordedBy: bigintRef('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('finance_invoices_number_issued_unique').on(t.number).where(sql`status = 'issued'`),
    uniqueIndex('finance_invoices_access_key_issued_unique')
      .on(t.accessKey)
      .where(sql`status = 'issued' and access_key is not null`),
    index('finance_invoices_client_id_index').on(t.clientId),
    index('finance_invoices_issued_on_index').on(t.issuedOn),
    index('finance_invoices_recorded_by_index').on(t.recordedBy),
    enumCheck('finance_invoices', t.status, FinanceInvoiceStatus.values),
    check('finance_invoices_amount_positive_check', sql`${t.amountCents} > 0`),
  ],
);

// ---------------------------------------------------------------------------
// 7. Títulos a receber e a pagar (nunca apagados pela tela; só cancelados)

export const financeEntries = pgTable(
  'finance_entries',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    direction: text('direction', { enum: FinanceDirection.values }).notNull(),
    status: text('status', { enum: FinanceEntryStatus.values })
      .notNull()
      .default(FinanceEntryStatus.Open),
    /** Só o a receber, e sempre nele: "2026/0123" (`nextDocumentNumber(tx, 'receivable')`). */
    code: text('code').unique('finance_entries_code_unique'),
    codeYear: smallint('code_year'),
    codeSeq: integer('code_seq'),
    /** Obrigatório no a receber (até a anonimização da LGPD); opcional no a pagar (margem). */
    clientId: bigintRef('client_id').references(() => clients.id, { onDelete: 'set null' }),
    /** Fornecedor do a pagar; "Cliente excluído" no a receber anonimizado. */
    counterpartyName: text('counterparty_name'),
    categoryId: bigintRef('category_id')
      .notNull()
      .references(() => financeCategories.id, { onDelete: 'restrict' }),
    accountId: bigintRef('account_id').references(() => financeAccounts.id, {
      onDelete: 'set null',
    }),
    recurrenceId: bigintRef('recurrence_id').references(() => financeRecurrences.id, {
      onDelete: 'set null',
    }),
    /** Mês de competência (dia 1). */
    competence: date('competence', { mode: 'string' }).notNull(),
    dueOn: date('due_on', { mode: 'string' }).notNull(),
    description: text('description').notNull(),
    /** Observação interna (até 2.000): nunca no portal nem no link. */
    notes: text('notes'),
    jobLabel: text('job_label'),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    /** Σ principal dos recebimentos não estornados (conferido por `checkFinanceIntegrity`). */
    paidCents: bigint('paid_cents', { mode: 'number' }).notNull().default(0),
    paidOn: date('paid_on', { mode: 'string' }),
    canceledAt: timestamptz('canceled_at'),
    canceledBy: bigintRef('canceled_by').references(() => users.id, { onDelete: 'set null' }),
    cancelReason: text('cancel_reason'),
    /** ULID comum às parcelas de um plano. */
    installmentGroup: text('installment_group'),
    installmentNumber: smallint('installment_number'),
    installmentCount: smallint('installment_count'),
    /** Orçamento de origem e a parcela materializada (F4-8: uma parcela, um título). */
    quoteId: bigintRef('quote_id').references(() => quotes.id, { onDelete: 'set null' }),
    quoteInstallmentId: bigintRef('quote_installment_id').references(() => quoteInstallments.id, {
      onDelete: 'set null',
    }),
    paymentMethod: text('payment_method', { enum: FinancePaymentMethod.values }),
    /** Boleto do banco: só `https:` e a linha com 47 ou 48 dígitos. */
    boletoUrl: text('boleto_url'),
    boletoLine: text('boleto_line'),
    clientVisible: boolean('client_visible').notNull().default(true),
    invoiceId: bigintRef('invoice_id').references((): AnyPgColumn => financeInvoices.id, {
      onDelete: 'set null',
    }),
    /** "Nota não exigida" com o motivo. */
    invoiceWaivedReason: text('invoice_waived_reason'),
    remindersPaused: boolean('reminders_paused').notNull().default(false),
    /** Último dia sem lembrete (inclusive): "Já paguei" põe hoje + 3. */
    remindersSnoozedUntil: date('reminders_snoozed_until', { mode: 'string' }),
    anonymizedAt: timestamptz('anonymized_at'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    updatedBy: bigintRef('updated_by').references(() => users.id, { onDelete: 'set null' }),
    lockVersion: lockVersionColumn(),
    /**
     * Extras da galeria (ESPEC-FASE-5, G.3; migration 0021): o título nasce da escolha enviada.
     * `set null`, não cascade: o título sobrevive à exclusão da galeria e do cliente (anonimizado
     * pela 0015). Só no a receber.
     */
    galleryId: bigintRef('gallery_id').references((): AnyPgColumn => galleries.id, {
      onDelete: 'set null',
    }),
    gallerySubmissionId: bigintRef('gallery_submission_id').references(
      (): AnyPgColumn => gallerySubmissions.id,
      { onDelete: 'set null' },
    ),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('finance_entries_code_year_code_seq_unique').on(t.codeYear, t.codeSeq),
    index('finance_entries_direction_status_due_on_index').on(t.direction, t.status, t.dueOn),
    index('finance_entries_open_receivable_due_on_index')
      .on(t.dueOn)
      .where(sql`status = 'open' and direction = 'receivable'`),
    index('finance_entries_client_id_due_on_index').on(t.clientId, t.dueOn),
    index('finance_entries_competence_index').on(t.competence),
    index('finance_entries_recurrence_id_index').on(t.recurrenceId),
    uniqueIndex('finance_entries_recurrence_id_competence_unique')
      .on(t.recurrenceId, t.competence)
      .where(sql`recurrence_id is not null`),
    index('finance_entries_installment_group_index').on(t.installmentGroup),
    index('finance_entries_category_id_index').on(t.categoryId),
    index('finance_entries_account_id_index').on(t.accountId),
    index('finance_entries_canceled_by_index').on(t.canceledBy),
    index('finance_entries_quote_id_index').on(t.quoteId),
    index('finance_entries_quote_installment_id_index').on(t.quoteInstallmentId),
    uniqueIndex('finance_entries_quote_installment_id_unique')
      .on(t.quoteInstallmentId)
      .where(sql`quote_installment_id is not null`),
    index('finance_entries_invoice_id_index').on(t.invoiceId),
    index('finance_entries_created_by_index').on(t.createdBy),
    index('finance_entries_updated_by_index').on(t.updatedBy),
    index('finance_entries_gallery_id_index').on(t.galleryId),
    index('finance_entries_gallery_submission_id_index').on(t.gallerySubmissionId),
    // Um título por escolha enviada e um título de extras aberto por galeria (G2 soma no aberto).
    uniqueIndex('finance_entries_gallery_submission_id_unique')
      .on(t.gallerySubmissionId)
      .where(sql`gallery_submission_id is not null`),
    uniqueIndex('finance_entries_gallery_open_extras_unique')
      .on(t.galleryId)
      .where(sql`gallery_id is not null and status = 'open'`),
    check(
      'finance_entries_gallery_check',
      sql`(${t.galleryId} is null and ${t.gallerySubmissionId} is null) or ${t.direction} = 'receivable'`,
    ),
    enumCheck('finance_entries', t.direction, FinanceDirection.values),
    enumCheck('finance_entries', t.status, FinanceEntryStatus.values),
    enumCheck('finance_entries', t.paymentMethod, FinancePaymentMethod.values),
    check(
      'finance_entries_code_direction_check',
      sql`case when ${t.direction} = 'receivable' then ${t.code} is not null and ${t.codeYear} is not null and ${t.codeSeq} is not null else ${t.code} is null and ${t.codeYear} is null and ${t.codeSeq} is null end`,
    ),
    check(
      'finance_entries_client_check',
      sql`${t.direction} = 'payable' or ${t.clientId} is not null or ${t.anonymizedAt} is not null`,
    ),
    check('finance_entries_competence_first_day_check', sql`extract(day from ${t.competence}) = 1`),
    check(
      'finance_entries_amount_range_check',
      sql`${t.amountCents} > 0 and ${t.amountCents} <= 999999999`,
    ),
    check('finance_entries_paid_range_check', sql`${t.paidCents} between 0 and ${t.amountCents}`),
    check(
      'finance_entries_status_coherence_check',
      sql`case ${t.status} when 'paid' then ${t.paidCents} = ${t.amountCents} when 'open' then ${t.paidCents} < ${t.amountCents} when 'canceled' then ${t.paidCents} < ${t.amountCents} and ${t.canceledAt} is not null and ${t.cancelReason} is not null end`,
    ),
    check(
      'finance_entries_installment_check',
      sql`(${t.installmentGroup} is null and ${t.installmentNumber} is null and ${t.installmentCount} is null) or (${t.installmentGroup} is not null and ${t.installmentCount} between 1 and 36 and ${t.installmentNumber} between 1 and ${t.installmentCount})`,
    ),
    check(
      'finance_entries_boleto_check',
      sql`(${t.boletoUrl} is null or ${t.boletoUrl} ~ '^https://[^[:space:]/?#@]+([/?#][^[:space:]]*)?$') and (${t.boletoLine} is null or ${t.boletoLine} ~ '^[0-9]{47,48}$')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 8. Recebimentos e pagamentos (imutáveis; só o estorno muda a linha, e ela nunca sai)

export const financePayments = pgTable(
  'finance_payments',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    entryId: bigintRef('entry_id')
      .notNull()
      .references(() => financeEntries.id, { onDelete: 'restrict' }),
    accountId: bigintRef('account_id')
      .notNull()
      .references(() => financeAccounts.id, { onDelete: 'restrict' }),
    /** Data do crédito (nunca depois de hoje em Recife: conferido no caso de uso). */
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    /** O que entrou ou saiu da conta: principal + juros/multa − desconto. */
    cashCents: bigint('cash_cents', { mode: 'number' }).notNull(),
    principalCents: bigint('principal_cents', { mode: 'number' }).notNull(),
    chargesCents: bigint('charges_cents', { mode: 'number' }).notNull().default(0),
    discountCents: bigint('discount_cents', { mode: 'number' }).notNull().default(0),
    method: text('method', { enum: FinancePaymentMethod.values }).notNull(),
    /** UUID gerado no formulário a cada abertura (duplo clique e rede que caiu). */
    idempotencyKey: uuid('idempotency_key').notNull(),
    note: text('note'),
    voidedAt: timestamptz('voided_at'),
    voidedBy: bigintRef('voided_by').references(() => users.id, { onDelete: 'set null' }),
    voidReason: text('void_reason'),
    recordedBy: bigintRef('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('finance_payments_entry_id_idempotency_key_unique').on(t.entryId, t.idempotencyKey),
    index('finance_payments_account_id_paid_on_index').on(t.accountId, t.paidOn),
    index('finance_payments_paid_on_index').on(t.paidOn),
    index('finance_payments_voided_by_index').on(t.voidedBy),
    index('finance_payments_recorded_by_index').on(t.recordedBy),
    enumCheck('finance_payments', t.method, FinancePaymentMethod.values),
    check('finance_payments_cash_positive_check', sql`${t.cashCents} > 0`),
    check(
      'finance_payments_parts_check',
      sql`${t.principalCents} >= 0 and ${t.chargesCents} >= 0 and ${t.discountCents} >= 0`,
    ),
    check(
      'finance_payments_balance_check',
      sql`${t.cashCents} = ${t.principalCents} + ${t.chargesCents} - ${t.discountCents}`,
    ),
    check(
      'finance_payments_void_check',
      sql`(${t.voidedAt} is null and ${t.voidReason} is null and ${t.voidedBy} is null) or (${t.voidedAt} is not null and ${t.voidReason} is not null)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 9. Arquivos (comprovante, boleto, PDF e XML da nota)

export const financeFiles = pgTable(
  'finance_files',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    /** Exatamente um dono: o título ou a nota (`finance_files_owner_check`). */
    entryId: bigintRef('entry_id').references(() => financeEntries.id, { onDelete: 'cascade' }),
    invoiceId: bigintRef('invoice_id').references(() => financeInvoices.id, {
      onDelete: 'cascade',
    }),
    paymentId: bigintRef('payment_id').references(() => financePayments.id, {
      onDelete: 'set null',
    }),
    clientId: bigintRef('client_id').references(() => clients.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: FinanceFileKind.values }).notNull(),
    /**
     * `clients/<id>/financeiro/<ulid>.<ext>` (a receber e nota) ou
     * `agencia/financeiro/<AAAA>/<ulid>.<ext>` (a pagar): A.12. Nunca sai na exportação.
     */
    path: text('path').notNull(),
    originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    visibleToClient: boolean('visible_to_client').notNull().default(false),
    uploadedBy: bigintRef('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
    ...createdAtOnly(),
  },
  (t) => [
    index('finance_files_entry_id_index').on(t.entryId),
    uniqueIndex('finance_files_entry_id_sha256_unique')
      .on(t.entryId, t.sha256)
      .where(sql`entry_id is not null`),
    index('finance_files_invoice_id_index').on(t.invoiceId),
    index('finance_files_payment_id_index').on(t.paymentId),
    index('finance_files_client_id_index').on(t.clientId),
    index('finance_files_uploaded_by_index').on(t.uploadedBy),
    enumCheck('finance_files', t.kind, FinanceFileKind.values),
    check('finance_files_owner_check', sql`num_nonnulls(${t.entryId}, ${t.invoiceId}) = 1`),
  ],
);

// ---------------------------------------------------------------------------
// 10. Links de cobrança (`/pagar/<token>`; contrato de A.4: só o hash do token)

export const financeChargeLinks = pgTable(
  'finance_charge_links',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    tokenHash: text('token_hash').notNull().unique(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    entryId: bigintRef('entry_id')
      .notNull()
      .references(() => financeEntries.id, { onDelete: 'cascade' }),
    channel: text('channel', { enum: FinanceChargeChannel.values }).notNull(),
    /** `max(vencimento, hoje) + 60 dias` (o lembrete reemite). */
    expiresAt: timestamptz('expires_at').notNull(),
    revokedAt: timestamptz('revoked_at'),
    revokedReason: text('revoked_reason', { enum: FinanceChargeLinkRevokedReason.values }),
    revokedBy: bigintRef('revoked_by').references(() => users.id, { onDelete: 'set null' }),
    /** Só informativo (robô de prévia não conta): abrir nunca muda estado de negócio. */
    openCount: integer('open_count').notNull().default(0),
    firstOpenedAt: timestamptz('first_opened_at'),
    lastOpenedAt: timestamptz('last_opened_at'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    index('finance_charge_links_client_id_index').on(t.clientId),
    index('finance_charge_links_entry_id_index').on(t.entryId),
    index('finance_charge_links_expires_at_index').on(t.expiresAt),
    index('finance_charge_links_revoked_by_index').on(t.revokedBy),
    index('finance_charge_links_created_by_index').on(t.createdBy),
    enumCheck('finance_charge_links', t.channel, FinanceChargeChannel.values),
    enumCheck('finance_charge_links', t.revokedReason, FinanceChargeLinkRevokedReason.values),
  ],
);

// ---------------------------------------------------------------------------
// 11. Histórico de cobrança (lembretes, contatos, "Já paguei")

export const financeCollectionEvents = pgTable(
  'finance_collection_events',
  {
    id: primaryId(),
    entryId: bigintRef('entry_id')
      .notNull()
      .references(() => financeEntries.id, { onDelete: 'cascade' }),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: FinanceCollectionKind.values }).notNull(),
    /** Só no `reminder_email`: −3, 0, 3 ou 10 dias do vencimento `stage_due_on`. */
    offsetDays: smallint('offset_days'),
    stageDueOn: date('stage_due_on', { mode: 'string' }),
    outcome: text('outcome', { enum: FinanceCollectionOutcome.values }).notNull(),
    chargeLinkId: bigintRef('charge_link_id').references(() => financeChargeLinks.id, {
      onDelete: 'set null',
    }),
    actorId: bigintRef('actor_id').references(() => users.id, { onDelete: 'set null' }),
    message: text('message'),
    /** Só no `payer_notice` (o "Já paguei" pelo link). */
    ip: text('ip'),
    ...createdAtOnly(),
  },
  (t) => [
    index('finance_collection_events_entry_id_created_at_index').on(t.entryId, t.createdAt),
    uniqueIndex('finance_collection_events_reminder_unique')
      .on(t.entryId, t.offsetDays, t.stageDueOn)
      .where(sql`kind = 'reminder_email'`),
    index('finance_collection_events_client_id_index').on(t.clientId),
    index('finance_collection_events_charge_link_id_index').on(t.chargeLinkId),
    index('finance_collection_events_actor_id_index').on(t.actorId),
    enumCheck('finance_collection_events', t.kind, FinanceCollectionKind.values),
    enumCheck('finance_collection_events', t.outcome, FinanceCollectionOutcome.values),
  ],
);

// ---------------------------------------------------------------------------
// 12. Histórico do financeiro (só inclusão; fora da poda de 365 dias e da exclusão LGPD)

export const financeEvents = pgTable(
  'finance_events',
  {
    id: primaryId(),
    entity: text('entity', { enum: FinanceEventEntity.values }).notNull(),
    /** ULID do registro (nulo nas configurações, que não têm ULID). */
    entityUlid: text('entity_ulid'),
    /** Sem FK e sem `client_id`: sobrevive à exclusão do cliente (deixa de apontar para algo). */
    clientUlid: text('client_ulid'),
    event: text('event', { enum: FinanceEventType.values }).notNull(),
    actorUserUlid: text('actor_user_ulid'),
    /** "Ana Souza", "Rotina automática", "Cliente pelo link". */
    actorLabel: text('actor_label').notNull(),
    source: text('source', { enum: FinanceEventSource.values }).notNull(),
    /** Só campos financeiros; nunca e-mail, telefone ou observação. */
    before: jsonb('before').$type<FinanceEventSnapshot>(),
    after: jsonb('after').$type<FinanceEventSnapshot>(),
    reason: text('reason'),
    /** Relógio do banco no instante do evento (ordem certa dentro da mesma transação). */
    createdAt: timestamptz('created_at').notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    index('finance_events_entity_ulid_created_at_index').on(t.entityUlid, t.createdAt),
    index('finance_events_client_ulid_index').on(t.clientUlid),
    index('finance_events_created_at_index').on(t.createdAt),
    enumCheck('finance_events', t.entity, FinanceEventEntity.values),
    enumCheck('finance_events', t.event, FinanceEventType.values),
    enumCheck('finance_events', t.source, FinanceEventSource.values),
  ],
);
