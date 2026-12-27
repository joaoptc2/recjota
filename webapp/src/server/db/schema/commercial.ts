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
} from 'drizzle-orm/pg-core';
import { AcceptanceChannel } from '../../../shared/enums/acceptance-channel';
import { BillingKind } from '../../../shared/enums/billing-kind';
import { BillingReleasedReason } from '../../../shared/enums/billing-released-reason';
import { BrDocumentKind } from '../../../shared/enums/br-document-kind';
import { CommercialActorKind } from '../../../shared/enums/commercial-actor-kind';
import { CommercialEventType } from '../../../shared/enums/commercial-event-type';
import { CommercialLinkPurpose } from '../../../shared/enums/commercial-link-purpose';
import { CommercialLinkRevokedReason } from '../../../shared/enums/commercial-link-revoked-reason';
import { CommercialOtpPurpose } from '../../../shared/enums/commercial-otp-purpose';
import { CommercialPdfStatus } from '../../../shared/enums/commercial-pdf-status';
import { ContractStatus } from '../../../shared/enums/contract-status';
import { ContractVersionStatus } from '../../../shared/enums/contract-version-status';
import { InstallmentDueKind } from '../../../shared/enums/installment-due-kind';
import { InstallmentKind } from '../../../shared/enums/installment-kind';
import { LeadStatus } from '../../../shared/enums/lead-status';
import { PaymentMethodHint } from '../../../shared/enums/payment-method-hint';
import { QuoteDiscountKind } from '../../../shared/enums/quote-discount-kind';
import { QuoteStatus } from '../../../shared/enums/quote-status';
import { QuoteVersionStatus } from '../../../shared/enums/quote-version-status';
import { ReportedAcceptanceChannel } from '../../../shared/enums/reported-acceptance-channel';
import { ServiceUnit } from '../../../shared/enums/service-unit';
import { SignerParty } from '../../../shared/enums/signer-party';
import { SignerStatus } from '../../../shared/enums/signer-status';
import type { QuoteCondition } from '../../../shared/rules/commercial/conditions';
import type { ContractClause } from '../../../shared/rules/commercial/contract-clauses';
import type { ContractTerms } from '../../../shared/rules/commercial/contract-terms';
import type { LicenseTerms } from '../../../shared/rules/commercial/license';
import type { ContratadaSnapshot, PartySnapshot } from '../../../shared/rules/commercial/party';
import {
  bigintRef,
  createdAtOnly,
  enumCheck,
  lockVersionColumn,
  otpChallengeColumns,
  primaryId,
  timestamps,
  timestamptz,
  ulidColumn,
} from './_helpers';
import { clients } from './clients';
import { users } from './users';

/**
 * Comercial: catálogo, contatos, orçamentos e contratos (ESPEC-FASES-2-4, Parte G, G.3). Quinze
 * tabelas só do webapp (o Laravel não tem). Regras de A.3: dinheiro em centavos `bigint`,
 * percentual em pontos-base (`*_bps`), quantidade em milésimos (`*_milli`), data de calendário
 * como texto `AAAA-MM-DD`; enum é `text` + `enumCheck`; todo CHECK que não é de enum tem nome
 * `<tabela>_<regra>_check` e está em `INTEGRITY_CHECKS` (`tests/integration/db/schema.test.ts`).
 *
 * Os triggers (G.3.3) são escritos à mão no fim de `drizzle/0009_comercial.sql` (o snapshot do
 * drizzle não registra trigger): `commercial_bump_lock_version` nas tabelas com `lock_version`
 * editadas pela agência; `quote_versions_guard` e `contract_versions_guard` (versão congelada);
 * `quote_version_children_guard` (itens e parcelas da versão congelada); `quote_acceptances_guard`
 * (comprovante); `contract_signers_guard` (assinatura feita); e `commercial_events_forbid_update`
 * com a função genérica `recjota_forbid_update()`. Nenhum trigger de DELETE: a cascata da exclusão
 * LGPD passa. O `P0001` não é traduzido: todo caso de uso recusa antes, com 409 e texto.
 *
 * `quotes` e `commercial_leads` são do cliente **ou** do contato; `contracts` sempre de um
 * cliente. Toda tabela com `client_id` cascateia e entra na exportação e na exclusão LGPD (A.14).
 */

/** Textos das caixas marcadas no aceite ou na assinatura, como foram mostrados. */
export type CommercialConsentTexts = Record<string, string>;

// ---------------------------------------------------------------------------
// 1. Configurações (linha única, criada sob demanda por `ensureCommercialSettings`)

export const commercialSettings = pgTable(
  'commercial_settings',
  {
    /** Sempre 1 (`commercial_settings_singleton_check`). */
    id: smallint('id').primaryKey().default(1),
    contractorLegalName: text('contractor_legal_name').notNull(),
    contractorTradeName: text('contractor_trade_name'),
    /** CNPJ normalizado (14 caracteres, inclusive o alfanumérico). */
    contractorDocument: text('contractor_document').notNull(),
    contractorAddress: text('contractor_address'),
    contractorCityUf: text('contractor_city_uf'),
    contractorEmail: text('contractor_email'),
    contractorPhone: text('contractor_phone'),
    contractorWebsite: text('contractor_website'),
    /** Quem assina pela agência (precisa de `contracts.sign_for_agency`). */
    signerUserId: bigintRef('signer_user_id').references(() => users.id, { onDelete: 'set null' }),
    signerTitle: text('signer_title'),
    forumCityUf: text('forum_city_uf').notNull().default('Recife/PE'),
    quoteValidityDays: smallint('quote_validity_days').notNull().default(15),
    signatureDeadlineDays: smallint('signature_deadline_days').notNull().default(30),
    defaultConditions: jsonb('default_conditions').$type<QuoteCondition[]>().notNull(),
    lateFeeBpsPj: integer('late_fee_bps_pj').notNull().default(200),
    interestMonthlyBpsPj: integer('interest_monthly_bps_pj').notNull().default(100),
    correctionIndex: text('correction_index').notNull().default('IPCA'),
    incidentNoticeBusinessDays: smallint('incident_notice_business_days').notNull().default(2),
    suboperators: text('suboperators'),
    updatedBy: bigintRef('updated_by').references(() => users.id, { onDelete: 'set null' }),
    lockVersion: lockVersionColumn(),
    ...timestamps(),
  },
  (t) => [
    index('commercial_settings_signer_user_id_index').on(t.signerUserId),
    index('commercial_settings_updated_by_index').on(t.updatedBy),
    check('commercial_settings_singleton_check', sql`${t.id} = 1`),
    check('commercial_settings_validity_days_check', sql`${t.quoteValidityDays} between 1 and 90`),
  ],
);

// ---------------------------------------------------------------------------
// 3. Catálogo de serviços (da agência)

export const serviceCatalogItems = pgTable(
  'service_catalog_items',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    name: text('name').notNull(),
    description: text('description'),
    unit: text('unit', { enum: ServiceUnit.values }).notNull(),
    /** Rótulo livre da unidade (quando `unit = outro`). */
    unitLabel: text('unit_label'),
    defaultPriceCents: bigint('default_price_cents', { mode: 'number' }).notNull(),
    billing: text('billing', { enum: BillingKind.values }).notNull().default(BillingKind.Once),
    includedRevisionRounds: smallint('included_revision_rounds'),
    deliveryBusinessDays: smallint('delivery_business_days'),
    licenseDefaults: jsonb('license_defaults').$type<LicenseTerms>(),
    /** Só do webapp (ESPEC-FASE-5, G.3; migration 0021): fotos do pacote (`unit = pacote_fotos`). */
    photosIncluded: integer('photos_included'),
    /** Só do webapp (0021): preço de cada foto além do pacote, em centavos. */
    extraPhotoCents: bigint('extra_photo_cents', { mode: 'number' }),
    position: integer('position').notNull().default(0),
    archivedAt: timestamptz('archived_at'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    lockVersion: lockVersionColumn(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('service_catalog_items_name_unique')
      .on(sql`lower(${t.name})`)
      .where(sql`archived_at is null`),
    index('service_catalog_items_archived_at_position_index').on(t.archivedAt, t.position),
    index('service_catalog_items_created_by_index').on(t.createdBy),
    enumCheck('service_catalog_items', t.unit, ServiceUnit.values),
    enumCheck('service_catalog_items', t.billing, BillingKind.values),
    check('service_catalog_items_price_check', sql`${t.defaultPriceCents} >= 0`),
    // Pacote de fotos (ESPEC-FASE-5, G.3; migration 0021): quantidade só no pacote (1 a 1.000) e preço
    // da foto extra opcional, só no pacote (0 a R$ 10.000,00).
    check(
      'service_catalog_items_photo_package_check',
      sql`(${t.unit} = 'pacote_fotos') = (${t.photosIncluded} is not null) and (${t.photosIncluded} is null or ${t.photosIncluded} between 1 and 1000) and (${t.extraPhotoCents} is null or (${t.unit} = 'pacote_fotos' and ${t.extraPhotoCents} between 0 and 1000000))`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Contatos (quem ainda não é cliente)

export const commercialLeads = pgTable(
  'commercial_leads',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    contactName: text('contact_name').notNull(),
    organizationName: text('organization_name'),
    /** CPF ou CNPJ normalizado. */
    document: text('document'),
    documentKind: text('document_kind', { enum: BrDocumentKind.values }),
    email: text('email'),
    /** Só dígitos, com DDI. */
    phone: text('phone'),
    city: text('city'),
    source: text('source'),
    notes: text('notes'),
    status: text('status', { enum: LeadStatus.values }).notNull().default(LeadStatus.Open),
    lostReason: text('lost_reason'),
    ownerUserId: bigintRef('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** Cliente em que o contato virou (a exclusão do cliente leva o contato junto). */
    convertedClientId: bigintRef('converted_client_id').references(() => clients.id, {
      onDelete: 'cascade',
    }),
    convertedAt: timestamptz('converted_at'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    /**
     * Cabeça da trilha (C16, C15-02): `seq` e `hash` do último evento do documento, gravados pelo
     * banco a cada evento (`commercial_events_advance_head`, 0011). O app nunca escreve aqui; a
     * conferência da trilha exige que o último evento bata com eles (apagar o fim aparece).
     */
    trailSeq: integer('trail_seq'),
    trailHash: text('trail_hash'),
    lockVersion: lockVersionColumn(),
    ...timestamps(),
  },
  (t) => [
    index('commercial_leads_status_index').on(t.status),
    index('commercial_leads_email_lower_index').on(sql`lower(${t.email})`),
    index('commercial_leads_owner_user_id_index').on(t.ownerUserId),
    index('commercial_leads_converted_client_id_index').on(t.convertedClientId),
    index('commercial_leads_created_by_index').on(t.createdBy),
    enumCheck('commercial_leads', t.documentKind, BrDocumentKind.values),
    enumCheck('commercial_leads', t.status, LeadStatus.values),
  ],
);

// ---------------------------------------------------------------------------
// 5. Orçamento (cabeçalho)

export const quotes = pgTable(
  'quotes',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id').references(() => clients.id, { onDelete: 'cascade' }),
    leadId: bigintRef('lead_id').references(() => commercialLeads.id, { onDelete: 'cascade' }),
    /** Número "2026/113": nulos até o 1º envio (`quotes_number_pair_check`). */
    numberYear: smallint('number_year'),
    numberSeq: integer('number_seq'),
    title: text('title').notNull(),
    status: text('status', { enum: QuoteStatus.values }).notNull().default(QuoteStatus.Draft),
    currentVersion: integer('current_version').notNull().default(1),
    acceptedVersion: integer('accepted_version'),
    /** Validade da versão viva (cópia, para a rotina de vencimento). */
    expiresAt: timestamptz('expires_at'),
    ownerUserId: bigintRef('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    sentAt: timestamptz('sent_at'),
    acceptedAt: timestamptz('accepted_at'),
    declinedAt: timestamptz('declined_at'),
    declineReason: text('decline_reason'),
    canceledAt: timestamptz('canceled_at'),
    cancelReason: text('cancel_reason'),
    expiredAt: timestamptz('expired_at'),
    /** Contrato com a Fase 4: a partir daqui o financeiro pode cobrar. */
    billingReleasedAt: timestamptz('billing_released_at'),
    billingReleasedReason: text('billing_released_reason', {
      enum: BillingReleasedReason.values,
    }),
    restoreAttentionAt: timestamptz('restore_attention_at'),
    reminderStage: smallint('reminder_stage').notNull().default(0),
    /**
     * Cabeça da trilha (C16, C15-02): `seq` e `hash` do último evento do documento, gravados pelo
     * banco a cada evento (`commercial_events_advance_head`, 0011). O app nunca escreve aqui; a
     * conferência da trilha exige que o último evento bata com eles (apagar o fim aparece).
     */
    trailSeq: integer('trail_seq'),
    trailHash: text('trail_hash'),
    lockVersion: lockVersionColumn(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('quotes_number_unique')
      .on(t.numberYear, t.numberSeq)
      .where(sql`number_seq is not null`),
    index('quotes_client_id_index').on(t.clientId),
    index('quotes_lead_id_index').on(t.leadId),
    index('quotes_owner_user_id_index').on(t.ownerUserId),
    index('quotes_created_by_index').on(t.createdBy),
    index('quotes_status_index').on(t.status),
    index('quotes_sent_expires_at_index').on(t.expiresAt).where(sql`status = 'sent'`),
    index('quotes_status_updated_at_index').on(t.status, t.updatedAt.desc()),
    index('quotes_billing_released_at_index')
      .on(t.billingReleasedAt)
      .where(sql`billing_released_at is not null`),
    enumCheck('quotes', t.status, QuoteStatus.values),
    enumCheck('quotes', t.billingReleasedReason, BillingReleasedReason.values),
    check('quotes_party_check', sql`${t.clientId} is not null or ${t.leadId} is not null`),
    check('quotes_number_pair_check', sql`(${t.numberYear} is null) = (${t.numberSeq} is null)`),
  ],
);

// ---------------------------------------------------------------------------
// 6. Versão do orçamento (o documento)

export const quoteVersions = pgTable(
  'quote_versions',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    quoteId: bigintRef('quote_id')
      .notNull()
      .references(() => quotes.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    status: text('status', { enum: QuoteVersionStatus.values })
      .notNull()
      .default(QuoteVersionStatus.Draft),
    title: text('title').notNull(),
    subtitle: text('subtitle'),
    contratante: jsonb('contratante').$type<PartySnapshot>().notNull(),
    /** Cópia da contratada no congelamento. */
    contratada: jsonb('contratada').$type<ContratadaSnapshot>(),
    conditions: jsonb('conditions').$type<QuoteCondition[]>().notNull(),
    discountKind: text('discount_kind', { enum: QuoteDiscountKind.values })
      .notNull()
      .default(QuoteDiscountKind.None),
    discountBps: integer('discount_bps').notNull().default(0),
    discountCents: bigint('discount_cents', { mode: 'number' }).notNull().default(0),
    /** Totais calculados no servidor (`computeQuoteTotals`). */
    subtotalCents: bigint('subtotal_cents', { mode: 'number' }).notNull().default(0),
    discountTotalCents: bigint('discount_total_cents', { mode: 'number' }).notNull().default(0),
    totalOnceCents: bigint('total_once_cents', { mode: 'number' }).notNull().default(0),
    totalMonthlyCents: bigint('total_monthly_cents', { mode: 'number' }).notNull().default(0),
    monthlyDueDay: smallint('monthly_due_day'),
    estimatedTaxesBps: integer('estimated_taxes_bps'),
    validDays: smallint('valid_days').notNull().default(15),
    contractRequired: boolean('contract_required').notNull().default(true),
    issuedOn: date('issued_on', { mode: 'string' }),
    validUntil: date('valid_until', { mode: 'string' }),
    expiresAt: timestamptz('expires_at'),
    frozenAt: timestamptz('frozen_at'),
    /** `orcamento-v1`. */
    templateVersion: text('template_version'),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>(),
    documentHtml: text('document_html'),
    /** SHA-256 dos bytes UTF-8 de `document_html`. */
    contentSha256: text('content_sha256'),
    pdfStatus: text('pdf_status', { enum: CommercialPdfStatus.values })
      .notNull()
      .default(CommercialPdfStatus.None),
    pdfPath: text('pdf_path'),
    pdfSha256: text('pdf_sha256'),
    /** Só o tipo de `PdfRenderFailure`, nunca a mensagem crua. */
    pdfError: text('pdf_error'),
    sentBy: bigintRef('sent_by').references(() => users.id, { onDelete: 'set null' }),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    supersededAt: timestamptz('superseded_at'),
    lockVersion: lockVersionColumn(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('quote_versions_quote_id_version_unique').on(t.quoteId, t.version),
    uniqueIndex('quote_versions_quote_id_draft_unique').on(t.quoteId).where(sql`status = 'draft'`),
    uniqueIndex('quote_versions_quote_id_sent_unique').on(t.quoteId).where(sql`status = 'sent'`),
    index('quote_versions_pdf_status_index')
      .on(t.pdfStatus)
      .where(sql`pdf_status in ('pending', 'failed')`),
    index('quote_versions_sent_by_index').on(t.sentBy),
    index('quote_versions_created_by_index').on(t.createdBy),
    enumCheck('quote_versions', t.status, QuoteVersionStatus.values),
    enumCheck('quote_versions', t.discountKind, QuoteDiscountKind.values),
    enumCheck('quote_versions', t.pdfStatus, CommercialPdfStatus.values),
    check(
      'quote_versions_totals_check',
      sql`${t.subtotalCents} >= 0 and ${t.discountTotalCents} >= 0 and ${t.totalOnceCents} >= 0 and ${t.totalMonthlyCents} >= 0 and ${t.discountBps} >= 0 and ${t.discountCents} >= 0`,
    ),
    check(
      'quote_versions_monthly_due_day_range_check',
      sql`${t.monthlyDueDay} is null or ${t.monthlyDueDay} between 1 and 28`,
    ),
    check(
      'quote_versions_frozen_check',
      sql`${t.frozenAt} is null or (${t.documentHtml} is not null and ${t.contentSha256} is not null and ${t.snapshot} is not null and ${t.expiresAt} is not null)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 7. Itens da versão

export const quoteItems = pgTable(
  'quote_items',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    quoteVersionId: bigintRef('quote_version_id')
      .notNull()
      .references(() => quoteVersions.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull(),
    catalogItemId: bigintRef('catalog_item_id').references(() => serviceCatalogItems.id, {
      onDelete: 'set null',
    }),
    groupLabel: text('group_label'),
    name: text('name').notNull(),
    /** O envio exige que não esteja vazia (bloqueio do envio). */
    description: text('description').notNull().default(''),
    unit: text('unit', { enum: ServiceUnit.values }).notNull(),
    unitLabel: text('unit_label'),
    quantityMilli: integer('quantity_milli').notNull(),
    unitPriceCents: bigint('unit_price_cents', { mode: 'number' }).notNull(),
    lineTotalCents: bigint('line_total_cents', { mode: 'number' }).notNull(),
    billing: text('billing', { enum: BillingKind.values }).notNull().default(BillingKind.Once),
    months: smallint('months'),
    includedRevisionRounds: smallint('included_revision_rounds'),
    deliveryBusinessDays: smallint('delivery_business_days'),
    license: jsonb('license').$type<LicenseTerms>(),
    /** Só do webapp (ESPEC-FASE-5, G.3; migration 0021): fotos do pacote (`unit = pacote_fotos`). */
    photosIncluded: integer('photos_included'),
    /** Só do webapp (0021): preço de cada foto além do pacote, em centavos. */
    extraPhotoCents: bigint('extra_photo_cents', { mode: 'number' }),
    ...createdAtOnly(),
  },
  (t) => [
    uniqueIndex('quote_items_quote_version_id_position_unique').on(t.quoteVersionId, t.position),
    index('quote_items_catalog_item_id_index').on(t.catalogItemId),
    enumCheck('quote_items', t.unit, ServiceUnit.values),
    enumCheck('quote_items', t.billing, BillingKind.values),
    check('quote_items_quantity_check', sql`${t.quantityMilli} > 0`),
    check('quote_items_price_check', sql`${t.unitPriceCents} >= 0`),
    // Pacote de fotos (ESPEC-FASE-5, G.3; migration 0021): quantidade só no pacote (1 a 1.000) e preço
    // da foto extra opcional, só no pacote (0 a R$ 10.000,00).
    check(
      'quote_items_photo_package_check',
      sql`(${t.unit} = 'pacote_fotos') = (${t.photosIncluded} is not null) and (${t.photosIncluded} is null or ${t.photosIncluded} between 1 and 1000) and (${t.extraPhotoCents} is null or (${t.unit} = 'pacote_fotos' and ${t.extraPhotoCents} between 0 and 1000000))`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 8. Plano de pagamento da versão (contrato com a Fase 4)

export const quoteInstallments = pgTable(
  'quote_installments',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    quoteVersionId: bigintRef('quote_version_id')
      .notNull()
      .references(() => quoteVersions.id, { onDelete: 'cascade' }),
    seq: smallint('seq').notNull(),
    /** "Sinal", "Parcela 2 de 3", "Saldo na entrega". */
    label: text('label').notNull(),
    kind: text('kind', { enum: InstallmentKind.values }).notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    dueKind: text('due_kind', { enum: InstallmentDueKind.values }).notNull(),
    dueDays: smallint('due_days'),
    dueDate: date('due_date', { mode: 'string' }),
    milestoneLabel: text('milestone_label'),
    methodHint: text('method_hint', { enum: PaymentMethodHint.values })
      .notNull()
      .default(PaymentMethodHint.Pix),
    ...createdAtOnly(),
  },
  (t) => [
    uniqueIndex('quote_installments_quote_version_id_seq_unique').on(t.quoteVersionId, t.seq),
    enumCheck('quote_installments', t.kind, InstallmentKind.values),
    enumCheck('quote_installments', t.dueKind, InstallmentDueKind.values),
    enumCheck('quote_installments', t.methodHint, PaymentMethodHint.values),
    check('quote_installments_amount_check', sql`${t.amountCents} > 0`),
    check(
      'quote_installments_due_check',
      sql`(${t.dueKind} <> 'fixed_date' or ${t.dueDate} is not null) and (${t.dueKind} <> 'days_after_acceptance' or ${t.dueDays} is not null) and (${t.dueKind} <> 'on_delivery' or ${t.milestoneLabel} is not null)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 9. Links públicos (contrato de A.4: só o hash do token)

export const commercialLinks = pgTable(
  'commercial_links',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    tokenHash: text('token_hash').notNull().unique(),
    purpose: text('purpose', { enum: CommercialLinkPurpose.values }).notNull(),
    quoteId: bigintRef('quote_id').references(() => quotes.id, { onDelete: 'cascade' }),
    quoteVersionId: bigintRef('quote_version_id').references(() => quoteVersions.id, {
      onDelete: 'cascade',
    }),
    contractSignerId: bigintRef('contract_signer_id').references(
      (): AnyPgColumn => contractSigners.id,
      { onDelete: 'cascade' },
    ),
    recipientName: text('recipient_name'),
    recipientEmail: text('recipient_email'),
    recipientPhone: text('recipient_phone'),
    expiresAt: timestamptz('expires_at').notNull(),
    revokedAt: timestamptz('revoked_at'),
    revokedReason: text('revoked_reason', { enum: CommercialLinkRevokedReason.values }),
    /** Só informativo: abrir nunca muda estado de negócio. */
    lastOpenedAt: timestamptz('last_opened_at'),
    openCount: integer('open_count').notNull().default(0),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    index('commercial_links_quote_id_index').on(t.quoteId),
    index('commercial_links_quote_version_id_index').on(t.quoteVersionId),
    index('commercial_links_contract_signer_id_index').on(t.contractSignerId),
    index('commercial_links_created_by_index').on(t.createdBy),
    index('commercial_links_expires_at_index').on(t.expiresAt),
    index('commercial_links_recipient_email_lower_index').on(sql`lower(${t.recipientEmail})`),
    enumCheck('commercial_links', t.purpose, CommercialLinkPurpose.values),
    enumCheck('commercial_links', t.revokedReason, CommercialLinkRevokedReason.values),
    check(
      'commercial_links_target_check',
      sql`(${t.purpose} <> 'quote_acceptance' or (${t.quoteId} is not null and ${t.quoteVersionId} is not null)) and (${t.purpose} <> 'contract_signature' or ${t.contractSignerId} is not null)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 10. Desafios de código por e-mail (A.5)

export const commercialOtpChallenges = pgTable(
  'commercial_otp_challenges',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    purpose: text('purpose', { enum: CommercialOtpPurpose.values }).notNull(),
    /** Nulo no portal e na assinatura da agência. */
    linkId: bigintRef('link_id').references(() => commercialLinks.id, { onDelete: 'cascade' }),
    quoteVersionId: bigintRef('quote_version_id').references(() => quoteVersions.id, {
      onDelete: 'cascade',
    }),
    contractSignerId: bigintRef('contract_signer_id').references(
      (): AnyPgColumn => contractSigners.id,
      { onDelete: 'cascade' },
    ),
    /**
     * Nome, documento, tipo, cargo, empresa representada, textos das caixas e o `content_sha256`
     * mostrado na hora do pedido.
     */
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    requestedByUserId: bigintRef('requested_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...otpChallengeColumns(),
  },
  (t) => [
    index('commercial_otp_challenges_link_id_index').on(t.linkId),
    index('commercial_otp_challenges_quote_version_id_index').on(t.quoteVersionId),
    index('commercial_otp_challenges_contract_signer_id_index').on(t.contractSignerId),
    index('commercial_otp_challenges_requested_by_user_id_index').on(t.requestedByUserId),
    index('commercial_otp_challenges_email_lower_created_at_index').on(
      sql`lower(${t.email})`,
      t.createdAt,
    ),
    index('commercial_otp_challenges_created_at_index').on(t.createdAt),
    index('commercial_otp_challenges_open_link_id_index')
      .on(t.linkId)
      .where(sql`consumed_at is null and invalidated_at is null and locked_at is null`),
    enumCheck('commercial_otp_challenges', t.purpose, CommercialOtpPurpose.values),
  ],
);

// ---------------------------------------------------------------------------
// 11. Aceite do orçamento (evidência imutável; só `receipt_pdf_*` muda)

export const quoteAcceptances = pgTable(
  'quote_acceptances',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    quoteId: bigintRef('quote_id')
      .notNull()
      .unique()
      .references(() => quotes.id, { onDelete: 'cascade' }),
    quoteVersionId: bigintRef('quote_version_id')
      .notNull()
      .references(() => quoteVersions.id, { onDelete: 'cascade' }),
    channel: text('channel', { enum: AcceptanceChannel.values }).notNull(),
    /** As referências viram nulo quando o link ou o desafio somem (limpeza dos 30 dias). */
    linkId: bigintRef('link_id').references(() => commercialLinks.id, { onDelete: 'set null' }),
    otpChallengeId: bigintRef('otp_challenge_id').references(() => commercialOtpChallenges.id, {
      onDelete: 'set null',
    }),
    portalUserId: bigintRef('portal_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    signerName: text('signer_name').notNull(),
    signerDocument: text('signer_document'),
    signerDocumentKind: text('signer_document_kind', { enum: BrDocumentKind.values }),
    signerRole: text('signer_role'),
    /** Empresa representada (PJ). */
    represents: text('represents'),
    signerEmail: text('signer_email'),
    emailVerifiedAt: timestamptz('email_verified_at'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    /** Relógio do banco, ou a data informada no aceite informado pela agência. */
    acceptedAt: timestamptz('accepted_at').notNull(),
    contentSha256: text('content_sha256').notNull(),
    pdfSha256: text('pdf_sha256'),
    /** `aceite-v1`. */
    consentVersion: text('consent_version').notNull(),
    consentTexts: jsonb('consent_texts').$type<CommercialConsentTexts>().notNull(),
    reportedBy: bigintRef('reported_by').references(() => users.id, { onDelete: 'set null' }),
    reportedChannel: text('reported_channel', { enum: ReportedAcceptanceChannel.values }),
    reportedNote: text('reported_note'),
    reportedEvidencePath: text('reported_evidence_path'),
    reportedEvidenceSha256: text('reported_evidence_sha256'),
    receiptPdfStatus: text('receipt_pdf_status', { enum: CommercialPdfStatus.values })
      .notNull()
      .default(CommercialPdfStatus.Pending),
    receiptPdfPath: text('receipt_pdf_path'),
    receiptPdfSha256: text('receipt_pdf_sha256'),
    eventHash: text('event_hash').notNull(),
    ...createdAtOnly(),
  },
  (t) => [
    index('quote_acceptances_quote_version_id_index').on(t.quoteVersionId),
    index('quote_acceptances_link_id_index').on(t.linkId),
    index('quote_acceptances_otp_challenge_id_index').on(t.otpChallengeId),
    index('quote_acceptances_portal_user_id_index').on(t.portalUserId),
    index('quote_acceptances_reported_by_index').on(t.reportedBy),
    enumCheck('quote_acceptances', t.channel, AcceptanceChannel.values),
    enumCheck('quote_acceptances', t.signerDocumentKind, BrDocumentKind.values),
    enumCheck('quote_acceptances', t.reportedChannel, ReportedAcceptanceChannel.values),
    enumCheck('quote_acceptances', t.receiptPdfStatus, CommercialPdfStatus.values),
    check(
      'quote_acceptances_document_check',
      sql`${t.channel} not in ('link', 'portal') or ${t.signerDocument} is not null`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 12. Contrato (sempre de um cliente)

export const contracts = pgTable(
  'contracts',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    quoteId: bigintRef('quote_id')
      .notNull()
      .references(() => quotes.id, { onDelete: 'cascade' }),
    quoteAcceptanceId: bigintRef('quote_acceptance_id')
      .notNull()
      .references(() => quoteAcceptances.id, { onDelete: 'cascade' }),
    numberYear: smallint('number_year'),
    numberSeq: integer('number_seq'),
    title: text('title').notNull(),
    status: text('status', { enum: ContractStatus.values }).notNull().default(ContractStatus.Draft),
    currentVersion: integer('current_version').notNull().default(1),
    signedVersion: integer('signed_version'),
    signedAt: timestamptz('signed_at'),
    canceledAt: timestamptz('canceled_at'),
    cancelReason: text('cancel_reason'),
    restoreAttentionAt: timestamptz('restore_attention_at'),
    reminderStage: smallint('reminder_stage').notNull().default(0),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    /**
     * Cabeça da trilha (C16, C15-02): `seq` e `hash` do último evento do documento, gravados pelo
     * banco a cada evento (`commercial_events_advance_head`, 0011). O app nunca escreve aqui; a
     * conferência da trilha exige que o último evento bata com eles (apagar o fim aparece).
     */
    trailSeq: integer('trail_seq'),
    trailHash: text('trail_hash'),
    lockVersion: lockVersionColumn(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('contracts_number_unique')
      .on(t.numberYear, t.numberSeq)
      .where(sql`number_seq is not null`),
    uniqueIndex('contracts_quote_id_active_unique').on(t.quoteId).where(sql`status <> 'canceled'`),
    index('contracts_client_id_index').on(t.clientId),
    index('contracts_quote_id_index').on(t.quoteId),
    index('contracts_quote_acceptance_id_index').on(t.quoteAcceptanceId),
    index('contracts_created_by_index').on(t.createdBy),
    index('contracts_status_index').on(t.status),
    enumCheck('contracts', t.status, ContractStatus.values),
  ],
);

// ---------------------------------------------------------------------------
// 13. Versão do contrato

export const contractVersions = pgTable(
  'contract_versions',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    contractId: bigintRef('contract_id')
      .notNull()
      .references(() => contracts.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    status: text('status', { enum: ContractVersionStatus.values })
      .notNull()
      .default(ContractVersionStatus.Draft),
    terms: jsonb('terms').$type<ContractTerms>().notNull(),
    contratante: jsonb('contratante').$type<PartySnapshot>().notNull(),
    contratada: jsonb('contratada').$type<ContratadaSnapshot>(),
    specialConditions: text('special_conditions'),
    clauses: jsonb('clauses').$type<ContractClause[]>(),
    /** `contrato-v1`. */
    templateVersion: text('template_version'),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>(),
    documentHtml: text('document_html'),
    contentSha256: text('content_sha256'),
    /** 16 caracteres Crockford (mostrado como `XXXX-XXXX-XXXX-XXXX`). */
    verificationCode: text('verification_code').unique(),
    authorRightsAttestedBy: bigintRef('author_rights_attested_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    authorRightsAttestedAt: timestamptz('author_rights_attested_at'),
    frozenAt: timestamptz('frozen_at'),
    sentAt: timestamptz('sent_at'),
    signingDeadlineAt: timestamptz('signing_deadline_at'),
    completedAt: timestamptz('completed_at'),
    pdfStatus: text('pdf_status', { enum: CommercialPdfStatus.values })
      .notNull()
      .default(CommercialPdfStatus.None),
    pdfPath: text('pdf_path'),
    pdfSha256: text('pdf_sha256'),
    pdfError: text('pdf_error'),
    finalPdfStatus: text('final_pdf_status', { enum: CommercialPdfStatus.values })
      .notNull()
      .default(CommercialPdfStatus.None),
    finalPdfPath: text('final_pdf_path'),
    finalPdfSha256: text('final_pdf_sha256'),
    finalPdfError: text('final_pdf_error'),
    supersededAt: timestamptz('superseded_at'),
    voidReason: text('void_reason'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    lockVersion: lockVersionColumn(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('contract_versions_contract_id_version_unique').on(t.contractId, t.version),
    uniqueIndex('contract_versions_contract_id_draft_unique')
      .on(t.contractId)
      .where(sql`status = 'draft'`),
    uniqueIndex('contract_versions_contract_id_sent_unique')
      .on(t.contractId)
      .where(sql`status = 'sent'`),
    index('contract_versions_final_pdf_status_index')
      .on(t.finalPdfStatus)
      .where(sql`final_pdf_status in ('pending', 'failed')`),
    index('contract_versions_author_rights_attested_by_index').on(t.authorRightsAttestedBy),
    index('contract_versions_created_by_index').on(t.createdBy),
    enumCheck('contract_versions', t.status, ContractVersionStatus.values),
    enumCheck('contract_versions', t.pdfStatus, CommercialPdfStatus.values),
    enumCheck('contract_versions', t.finalPdfStatus, CommercialPdfStatus.values),
  ],
);

// ---------------------------------------------------------------------------
// 14. Signatários (contratada 1, contratante 2)

export const contractSigners = pgTable(
  'contract_signers',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    contractVersionId: bigintRef('contract_version_id')
      .notNull()
      .references(() => contractVersions.id, { onDelete: 'cascade' }),
    party: text('party', { enum: SignerParty.values }).notNull(),
    signOrder: smallint('sign_order').notNull(),
    name: text('name').notNull(),
    document: text('document').notNull(),
    documentKind: text('document_kind', { enum: BrDocumentKind.values }).notNull(),
    roleTitle: text('role_title'),
    email: text('email').notNull(),
    userId: bigintRef('user_id').references(() => users.id, { onDelete: 'set null' }),
    status: text('status', { enum: SignerStatus.values }).notNull().default(SignerStatus.Pending),
    signedAt: timestamptz('signed_at'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    otpChallengeId: bigintRef('otp_challenge_id').references(() => commercialOtpChallenges.id, {
      onDelete: 'set null',
    }),
    emailVerifiedAt: timestamptz('email_verified_at'),
    consentTexts: jsonb('consent_texts').$type<CommercialConsentTexts>(),
    eventHash: text('event_hash'),
    declinedAt: timestamptz('declined_at'),
    declineReason: text('decline_reason'),
    voidedAt: timestamptz('voided_at'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('contract_signers_contract_version_id_party_sign_order_unique').on(
      t.contractVersionId,
      t.party,
      t.signOrder,
    ),
    index('contract_signers_user_id_index').on(t.userId),
    index('contract_signers_otp_challenge_id_index').on(t.otpChallengeId),
    index('contract_signers_email_lower_index').on(sql`lower(${t.email})`),
    enumCheck('contract_signers', t.party, SignerParty.values),
    enumCheck('contract_signers', t.documentKind, BrDocumentKind.values),
    enumCheck('contract_signers', t.status, SignerStatus.values),
  ],
);

// ---------------------------------------------------------------------------
// 15. Trilha (só inclusão, cadeia de hash; fora da retenção do activity_log)

export const commercialEvents = pgTable(
  'commercial_events',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    quoteId: bigintRef('quote_id').references(() => quotes.id, { onDelete: 'cascade' }),
    contractId: bigintRef('contract_id').references(() => contracts.id, { onDelete: 'cascade' }),
    leadId: bigintRef('lead_id').references(() => commercialLeads.id, { onDelete: 'cascade' }),
    /** `quote:<ulid>`, `contract:<ulid>` ou `lead:<ulid>`: a cadeia é por documento. */
    documentKey: text('document_key').notNull(),
    seq: integer('seq').notNull(),
    type: text('type', { enum: CommercialEventType.values }).notNull(),
    actorKind: text('actor_kind', { enum: CommercialActorKind.values }).notNull(),
    actorUserId: bigintRef('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorLabel: text('actor_label').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    /** Só ULIDs, hashes, versão e e-mail mascarado. */
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamptz('occurred_at').notNull().default(sql`clock_timestamp()`),
    prevHash: text('prev_hash'),
    hash: text('hash').notNull(),
  },
  (t) => [
    uniqueIndex('commercial_events_document_key_seq_unique').on(t.documentKey, t.seq),
    index('commercial_events_quote_id_index').on(t.quoteId),
    index('commercial_events_contract_id_index').on(t.contractId),
    index('commercial_events_lead_id_index').on(t.leadId),
    index('commercial_events_actor_user_id_index').on(t.actorUserId),
    enumCheck('commercial_events', t.type, CommercialEventType.values),
    enumCheck('commercial_events', t.actorKind, CommercialActorKind.values),
  ],
);
