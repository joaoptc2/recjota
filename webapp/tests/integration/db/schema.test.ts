import { readFileSync } from 'node:fs';
import path from 'node:path';
import { eq, getTableColumns, getTableName, is, sql } from 'drizzle-orm';
import { type PgColumn, PgTable } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb, getPool } from '@/server/db/client';
import {
  MIGRATIONS_FOLDER,
  MIGRATIONS_SCHEMA,
  MIGRATIONS_TABLE,
  runMigrations,
} from '@/server/db/migrate';
import * as schema from '@/server/db/schema';
import {
  briefs,
  calendarEvents,
  clientUser,
  commercialSettings,
  documentSequences,
  galleryComments,
  galleryDownloads,
  galleryEvents,
  posts,
  publishLogs,
  ReportRequestStatus,
  reportRequests,
  settings,
  systemHeartbeats,
  users,
} from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import {
  AcceptanceChannel,
  AccountType,
  ApprovalLinkAccess,
  ApprovalLinkScope,
  ApprovalRole,
  ApprovalStatus,
  BillingKind,
  BillingReleasedReason,
  BrDocumentKind,
  BriefStatus,
  CalendarEventType,
  ClientStatus,
  CloudProvider,
  CommercialActorKind,
  CommercialEventType,
  CommercialLinkPurpose,
  CommercialLinkRevokedReason,
  CommercialOtpPurpose,
  CommercialPdfStatus,
  ComplianceArea,
  ComplianceCheckStatus,
  ComplianceIdentityKind,
  ConnectionStatus,
  ContentIdeaStatus,
  ContractStatus,
  ContractVersionStatus,
  DecisionChannel,
  DocumentSequenceScope,
  FinanceAccountKind,
  FinanceAdjustmentIndex,
  FinanceCategoryKind,
  FinanceChargeChannel,
  FinanceChargeLinkRevokedReason,
  FinanceCollectionKind,
  FinanceCollectionOutcome,
  FinanceDirection,
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventSource,
  FinanceEventType,
  FinanceFileKind,
  FinanceInvoiceStatus,
  FinancePaymentMethod,
  FinanceRecurrenceStatus,
  GalleryClosedReason,
  GalleryCommentShortcut,
  GalleryDeadlineRule,
  GalleryDownloadStatus,
  GalleryEventKind,
  GalleryItemKind,
  GalleryMode,
  GalleryPackageSource,
  GalleryProofStatus,
  GalleryReviewerRole,
  GalleryStatus,
  GallerySubmissionChannel,
  IdentificationPlacement,
  ImageSubjectKind,
  InstallmentDueKind,
  InstallmentKind,
  LeadStatus,
  MaterialItemKind,
  MaterialItemStatus,
  MaterialRequestStatus,
  MediaProcessingStatus,
  MediaSource,
  PatientPresence,
  PaymentMethodHint,
  PostStatus,
  PostType,
  PublishStage,
  QuoteDiscountKind,
  QuoteStatus,
  QuoteVersionStatus,
  ReportedAcceptanceChannel,
  RoleName,
  ServiceUnit,
  SignerParty,
  SignerStatus,
  SocialPlatform,
  TaskPriority,
  TaskStatus,
  UserType,
} from '@/shared/enums';
import { suggestedConditions } from '@/shared/rules/commercial/conditions';
import { QUOTE_LIMITS } from '@/shared/rules/commercial/totals';
import {
  createCatalogItem,
  createCommercialEvent,
  createCommercialLink,
  createContract,
  createLead,
  createOtpChallenge,
  createQuote,
  createQuoteAcceptance,
  createQuoteVersion,
  createSentQuote,
} from '../../helpers/commercial';
import { listTables, quoteIdent, resetDb, testDatabaseName, withDatabase } from '../../helpers/db';
import {
  createApproval,
  createApprovalLink,
  createClient,
  createCloudConnection,
  createComment,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createGallerySubmission,
  createInvitation,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createTask,
  createUser,
} from '../../helpers/factories';
import {
  createApprovalGuest,
  createClientComplianceProfile,
  createContentIdea,
  createImageConsent,
  createMaterialRequest,
  createMaterialRequestItem,
  createPostComplianceCheck,
  linkImageConsentMedia,
} from '../../helpers/fase5';
import {
  createFinanceAccount,
  createFinanceChargeLink,
  createFinanceCollectionEvent,
  createFinanceEntry,
  createFinanceEvent,
  createFinanceFile,
  createFinanceInvoice,
  createFinancePayment,
  createFinanceRecurrence,
} from '../../helpers/finance';

const EXPECTED_TABLES = [
  'activity_log',
  'approval_guests',
  'approval_links',
  'approvals',
  'briefs',
  'calendar_events',
  'campaigns',
  'client_compliance_profiles',
  'client_settings',
  'client_user',
  'clients',
  'cloud_connections',
  'comments',
  'commercial_events',
  'commercial_leads',
  'commercial_links',
  'commercial_otp_challenges',
  'commercial_settings',
  'content_ideas',
  'contract_signers',
  'contract_versions',
  'contracts',
  'document_sequences',
  'finance_accounts',
  'finance_categories',
  'finance_charge_links',
  'finance_client_profiles',
  'finance_collection_events',
  'finance_entries',
  'finance_events',
  'finance_files',
  'finance_invoices',
  'finance_payments',
  'finance_recurrence_amounts',
  'finance_recurrences',
  'galleries',
  'gallery_comments',
  'gallery_downloads',
  'gallery_events',
  'gallery_items',
  'gallery_reviewers',
  'gallery_selection_items',
  'gallery_submissions',
  'gallery_suggestions',
  'hashtag_sets',
  'image_consent_media',
  'image_consent_post_takedowns',
  'image_consents',
  'invitations',
  'material_request_items',
  'material_requests',
  'media_assets',
  'media_folders',
  'metrics_account_daily',
  'metrics_post',
  'notifications',
  'password_reset_tokens',
  'post_compliance_checks',
  'post_media',
  'post_versions',
  'posts',
  'publish_logs',
  'publishing_quotas',
  'push_subscriptions',
  'quote_acceptances',
  'quote_installments',
  'quote_items',
  'quote_versions',
  'quotes',
  'report_requests',
  'reports',
  'service_catalog_items',
  'sessions',
  'settings',
  'social_accounts',
  'system_heartbeats',
  'tasks',
  'users',
];

/**
 * Tabelas só do webapp cujo registro aparece em URL (ESPEC-FASES-2-4 A.3: `ulidColumn` só nelas).
 * As demais tabelas novas (escolhas, sugestões, eventos) nunca saem do servidor por chave.
 */
const WEBAPP_ULID_TABLES: readonly string[] = [
  // Fase 5 (ESPEC-FASE-5, A.7), em ordem alfabética no meio das outras: `approval_guests`,
  // `content_ideas`, `image_consents`, `material_request_items`, `material_requests` e
  // `post_compliance_checks`. O perfil CFM (um por cliente), os vínculos termo↔mídia e as retiradas
  // não têm ulid; `comments.ulid` é anulável (linha antiga do Laravel) e tem o teste próprio.
  'approval_guests',
  // Comercial (G.3.2): `commercial_settings` (linha única) e `document_sequences` não têm ulid.
  'commercial_events',
  'commercial_leads',
  'commercial_links',
  'commercial_otp_challenges',
  'content_ideas',
  'contract_signers',
  'contract_versions',
  'contracts',
  // Financeiro (H.3.2): perfil, valores do fee, histórico de cobrança e `finance_events` não têm
  // ulid (nunca aparecem em URL).
  'finance_accounts',
  'finance_categories',
  'finance_charge_links',
  'finance_entries',
  'finance_files',
  'finance_invoices',
  'finance_payments',
  'finance_recurrences',
  'galleries',
  'gallery_comments',
  'gallery_downloads',
  'gallery_items',
  'gallery_reviewers',
  'gallery_submissions',
  'image_consents',
  'material_request_items',
  'material_requests',
  'post_compliance_checks',
  'quote_acceptances',
  'quote_installments',
  'quote_items',
  'quote_versions',
  'quotes',
  'service_catalog_items',
];

/** Tabelas do Laravel que não existem no webapp (fila/cache no Redis, papéis no código). */
const REMOVED_TABLES = [
  'jobs',
  'job_batches',
  'failed_jobs',
  'cache',
  'cache_locks',
  'permissions',
  'roles',
  'model_has_permissions',
  'model_has_roles',
  'role_has_permissions',
];

/** Toda coluna de enum e os valores que o check precisa aceitar. */
const ENUM_COLUMNS: Array<[table: string, column: string, values: readonly string[]]> = [
  ['users', 'type', UserType.values],
  ['users', 'role', RoleName.values],
  ['invitations', 'type', UserType.values],
  ['invitations', 'role', RoleName.values],
  ['clients', 'status', ClientStatus.values],
  ['report_requests', 'status', ReportRequestStatus.values],
  ['client_user', 'role', RoleName.values],
  // Papel na aprovação (ESPEC-FASE-5, A-D2; migration 0017).
  ['client_user', 'approval_role', ApprovalRole.values],
  ['social_accounts', 'platform', SocialPlatform.values],
  ['social_accounts', 'account_type', AccountType.values],
  ['social_accounts', 'connection_status', ConnectionStatus.values],
  ['cloud_connections', 'provider', CloudProvider.values],
  ['cloud_connections', 'status', ConnectionStatus.values],
  ['media_assets', 'source', MediaSource.values],
  ['media_assets', 'processing_status', MediaProcessingStatus.values],
  ['posts', 'type', PostType.values],
  ['posts', 'status', PostStatus.values],
  ['posts', 'approval_status', ApprovalStatus.values],
  ['publish_logs', 'stage', PublishStage.values],
  ['approvals', 'status', ApprovalStatus.values],
  ['approvals', 'decided_via', DecisionChannel.values],
  ['approval_links', 'scope', ApprovalLinkScope.values],
  // `content_idea` (ESPEC-FASE-5, A3): comentário no tema da pauta; o importador só aceita os do
  // Laravel (`LARAVEL_COMMENTABLE_TYPES`).
  ['comments', 'commentable_type', ['post', 'brief', 'content_idea']],
  ['tasks', 'priority', TaskPriority.values],
  ['tasks', 'status', TaskStatus.values],
  ['calendar_events', 'type', CalendarEventType.values],
  ['briefs', 'status', BriefStatus.values],
  // Galerias (só do webapp; ESPEC-FASES-2-4, F.3.2). `status_before_close` guarda o status de
  // antes do encerramento e aceita os mesmos valores de `status`.
  ['galleries', 'mode', GalleryMode.values],
  ['galleries', 'status', GalleryStatus.values],
  ['galleries', 'status_before_close', GalleryStatus.values],
  ['galleries', 'deadline_rule', GalleryDeadlineRule.values],
  ['galleries', 'closed_reason', GalleryClosedReason.values],
  ['gallery_items', 'kind', GalleryItemKind.values],
  ['gallery_items', 'proof_status', GalleryProofStatus.values],
  ['gallery_reviewers', 'role', GalleryReviewerRole.values],
  ['gallery_comments', 'shortcut', GalleryCommentShortcut.values],
  ['gallery_submissions', 'channel', GallerySubmissionChannel.values],
  ['gallery_events', 'kind', GalleryEventKind.values],
  ['gallery_downloads', 'status', GalleryDownloadStatus.values],
  // Comercial (só do webapp; ESPEC-FASES-2-4, G.3.1 e G.3.2) e a numeração compartilhada (A.8).
  ['document_sequences', 'scope', DocumentSequenceScope.values],
  ['service_catalog_items', 'unit', ServiceUnit.values],
  ['service_catalog_items', 'billing', BillingKind.values],
  ['commercial_leads', 'document_kind', BrDocumentKind.values],
  ['commercial_leads', 'status', LeadStatus.values],
  ['quotes', 'status', QuoteStatus.values],
  ['quotes', 'billing_released_reason', BillingReleasedReason.values],
  ['quote_versions', 'status', QuoteVersionStatus.values],
  ['quote_versions', 'discount_kind', QuoteDiscountKind.values],
  ['quote_versions', 'pdf_status', CommercialPdfStatus.values],
  ['quote_items', 'unit', ServiceUnit.values],
  ['quote_items', 'billing', BillingKind.values],
  ['quote_installments', 'kind', InstallmentKind.values],
  ['quote_installments', 'due_kind', InstallmentDueKind.values],
  ['quote_installments', 'method_hint', PaymentMethodHint.values],
  ['commercial_links', 'purpose', CommercialLinkPurpose.values],
  ['commercial_links', 'revoked_reason', CommercialLinkRevokedReason.values],
  ['commercial_otp_challenges', 'purpose', CommercialOtpPurpose.values],
  ['quote_acceptances', 'channel', AcceptanceChannel.values],
  ['quote_acceptances', 'signer_document_kind', BrDocumentKind.values],
  ['quote_acceptances', 'reported_channel', ReportedAcceptanceChannel.values],
  ['quote_acceptances', 'receipt_pdf_status', CommercialPdfStatus.values],
  ['contracts', 'status', ContractStatus.values],
  ['contract_versions', 'status', ContractVersionStatus.values],
  ['contract_versions', 'pdf_status', CommercialPdfStatus.values],
  ['contract_versions', 'final_pdf_status', CommercialPdfStatus.values],
  ['contract_signers', 'party', SignerParty.values],
  ['contract_signers', 'document_kind', BrDocumentKind.values],
  ['contract_signers', 'status', SignerStatus.values],
  ['commercial_events', 'type', CommercialEventType.values],
  ['commercial_events', 'actor_kind', CommercialActorKind.values],
  // Financeiro (só do webapp; ESPEC-FASES-2-4, H.3.1 e H.3.2).
  ['finance_accounts', 'kind', FinanceAccountKind.values],
  ['finance_categories', 'kind', FinanceCategoryKind.values],
  ['finance_recurrences', 'adjustment_index', FinanceAdjustmentIndex.values],
  ['finance_recurrences', 'payment_method', FinancePaymentMethod.values],
  ['finance_recurrences', 'status', FinanceRecurrenceStatus.values],
  ['finance_entries', 'direction', FinanceDirection.values],
  ['finance_entries', 'status', FinanceEntryStatus.values],
  ['finance_entries', 'payment_method', FinancePaymentMethod.values],
  ['finance_payments', 'method', FinancePaymentMethod.values],
  ['finance_invoices', 'status', FinanceInvoiceStatus.values],
  ['finance_files', 'kind', FinanceFileKind.values],
  ['finance_charge_links', 'channel', FinanceChargeChannel.values],
  ['finance_charge_links', 'revoked_reason', FinanceChargeLinkRevokedReason.values],
  ['finance_collection_events', 'kind', FinanceCollectionKind.values],
  ['finance_collection_events', 'outcome', FinanceCollectionOutcome.values],
  ['finance_events', 'entity', FinanceEventEntity.values],
  ['finance_events', 'event', FinanceEventType.values],
  ['finance_events', 'source', FinanceEventSource.values],
  // Fase 5 (ESPEC-FASE-5, A.7 e B.1; migrations 0018 a 0021).
  ['approval_guests', 'role', ApprovalRole.values],
  ['approval_links', 'access', ApprovalLinkAccess.values],
  ['content_ideas', 'format', PostType.values],
  ['content_ideas', 'status', ContentIdeaStatus.values],
  ['content_ideas', 'decided_via', DecisionChannel.values],
  ['material_requests', 'status', MaterialRequestStatus.values],
  ['material_request_items', 'kind', MaterialItemKind.values],
  ['material_request_items', 'status', MaterialItemStatus.values],
  ['client_compliance_profiles', 'area', ComplianceArea.values],
  ['client_compliance_profiles', 'identity_kind', ComplianceIdentityKind.values],
  ['client_compliance_profiles', 'identification_placement', IdentificationPlacement.values],
  ['post_compliance_checks', 'status', ComplianceCheckStatus.values],
  ['post_compliance_checks', 'identification_placement', IdentificationPlacement.values],
  ['image_consents', 'subject_kind', ImageSubjectKind.values],
  ['media_assets', 'patient_presence', PatientPresence.values],
  ['galleries', 'package_source', GalleryPackageSource.values],
];

/**
 * CHECKs que não são de enum (ESPEC-FASES-2-4, A.3, item 3): imutabilidade lógica e coerência de
 * valores. Nome `<tabela>_<regra>_check` (nunca `<tabela>_<coluna>_check`, reservado ao enum) e um
 * teste de violação por SQL direto para cada um (`tests/integration/commercial/immutability.test.ts`;
 * na Fase 4, o do financeiro). Criada no C1; a Fase 4 acrescenta os seus.
 */
const INTEGRITY_CHECKS: Array<[name: string, reason: string]> = [
  // Módulos por usuário (ESPEC-FASE-5, P.3; migration 0017); violados um a um no fim deste arquivo.
  ['users_modules_valid_check', 'módulos do catálogo, ao menos um, com as dependências'],
  ['users_modules_audience_check', 'usuário do cliente só com módulos do portal'],
  ['users_modules_owner_check', 'o proprietário nunca tem lista de módulos (tem todos)'],
  [
    'invitations_modules_valid_check',
    'módulos do convite do catálogo, ao menos um, com as dependências',
  ],
  ['invitations_modules_audience_check', 'convite de cliente só com módulos do portal'],
  ['invitations_modules_owner_check', 'convite de proprietário nunca tem lista de módulos'],
  [
    'commercial_settings_singleton_check',
    'as configurações do comercial são uma linha só (id = 1)',
  ],
  ['commercial_settings_validity_days_check', 'validade padrão do orçamento entre 1 e 90 dias'],
  ['service_catalog_items_price_check', 'preço padrão do catálogo nunca negativo'],
  ['quotes_party_check', 'todo orçamento é de um cliente ou de um contato'],
  ['quotes_number_pair_check', 'ano e sequencial do número existem juntos (nulos até o 1º envio)'],
  ['quote_versions_totals_check', 'totais e desconto da versão nunca negativos'],
  ['quote_versions_monthly_due_day_range_check', 'dia do fee entre 1 e 28'],
  ['quote_versions_frozen_check', 'versão congelada tem documento, hash, retrato e validade'],
  ['quote_items_quantity_check', 'quantidade do item maior que zero'],
  ['quote_items_price_check', 'preço unitário do item nunca negativo'],
  ['quote_installments_amount_check', 'parcela sempre maior que zero'],
  ['quote_installments_due_check', 'o vencimento da parcela tem o dado que o tipo pede'],
  ['commercial_links_target_check', 'o link aponta para o alvo do seu propósito'],
  ['quote_acceptances_document_check', 'aceite pelo link ou pelo portal tem CPF/CNPJ'],
  // Financeiro (H.3.5); violados um a um em tests/integration/finance/schema.test.ts.
  ['finance_accounts_opening_balance_pair_check', 'saldo inicial e a data dele andam juntos'],
  [
    'finance_accounts_card_days_check',
    'cartão tem dia de fechamento e de vencimento (1 a 31); as outras contas não',
  ],
  ['finance_recurrences_due_day_range_check', 'dia de vencimento do fee entre 1 e 31'],
  ['finance_recurrences_month_offset_range_check', 'o fee vence no mês do serviço ou no seguinte'],
  [
    'finance_recurrences_dates_check',
    'início, fim e cursor do fee no dia 1, sem fim antes do início',
  ],
  ['finance_recurrences_months_ahead_range_check', 'o fee gera de 0 a 6 meses à frente'],
  ['finance_recurrence_amounts_positive_check', 'valor do fee maior que zero'],
  ['finance_entries_code_direction_check', 'todo a receber tem código; o a pagar nunca tem'],
  [
    'finance_entries_client_check',
    'a receber tem cliente até a anonimização da LGPD; a pagar pode não ter',
  ],
  ['finance_entries_competence_first_day_check', 'competência é sempre o dia 1 do mês'],
  ['finance_entries_amount_range_check', 'valor do título entre R$ 0,01 e R$ 9.999.999,99'],
  ['finance_entries_paid_range_check', 'o recebido fica entre zero e o valor do título'],
  [
    'finance_entries_status_coherence_check',
    'pago quita o valor; aberto e cancelado ficam abaixo dele (cancelado com data e motivo)',
  ],
  ['finance_entries_installment_check', 'parcela tem grupo, número e total (1 a 36) coerentes'],
  ['finance_entries_boleto_check', 'boleto só com link https e linha de 47 ou 48 dígitos'],
  ['finance_payments_cash_positive_check', 'o que entrou ou saiu da conta é maior que zero'],
  ['finance_payments_parts_check', 'principal, juros/multa e desconto nunca negativos'],
  ['finance_payments_balance_check', 'valor da conta = principal + juros/multa − desconto'],
  ['finance_payments_void_check', 'estorno tem data e motivo juntos (o autor pode sumir)'],
  ['finance_invoices_amount_positive_check', 'valor da nota maior que zero'],
  ['finance_files_owner_check', 'arquivo tem exatamente um dono: o título ou a nota'],
  // Fase 5 (ESPEC-FASE-5, B.1; migrations 0018 a 0021): violados um a um no fim deste arquivo. Dois
  // nomes da ESPEC mudaram para não cair no padrão reservado ao enum (`<tabela>_<coluna>_check`):
  // `content_ideas_planned_date_check` → `_format_check` e
  // `client_settings_revision_rounds_limit_check` → `client_settings_revision_rounds_range_check`.
  ['content_ideas_month_format_check', 'mês da pauta no formato AAAA-MM'],
  [
    'content_ideas_planned_date_format_check',
    'data planejada AAAA-MM-DD dentro do mês do tema (ou vazia)',
  ],
  [
    'content_ideas_decision_coherence_check',
    'tema decidido tem data e versão da decisão; os outros não',
  ],
  ['content_ideas_sent_check', 'tema aguardando o cliente tem data de envio e prazo'],
  ['material_requests_due_on_format_check', 'prazo do pedido de material AAAA-MM-DD (ou vazio)'],
  [
    'material_requests_status_coherence_check',
    'pedido aberto foi enviado; concluído e cancelado têm a data',
  ],
  ['material_request_items_text_check', 'só item de texto guarda resposta escrita'],
  ['comments_timecode_check', 'ponto do vídeo entre 0 e 3 horas (em milissegundos)'],
  [
    'approvals_round_excluded_check',
    'rodada fora da conta tem data e motivo juntos, só em ajuste ou reprovação',
  ],
  [
    'client_settings_revision_rounds_range_check',
    'limite de rodadas de ajuste entre 0 e 20 (ou sem limite)',
  ],
  ['client_compliance_profiles_uf_format_check', 'UF do CRM com duas letras maiúsculas'],
  ['post_compliance_checks_version_check', 'conferência de uma versão do post (1 ou mais)'],
  [
    'post_compliance_checks_confirmed_pair_check',
    'conferência confirmada tem data e nome de quem confirmou; o rascunho não',
  ],
  ['image_consents_minor_guardian_check', 'termo de menor de idade tem o responsável'],
  ['image_consents_channels_array_check', 'termo autoriza ao menos um canal (lista)'],
  ['image_consents_valid_range_check', 'validade do termo não antes da assinatura'],
  ['image_consents_file_set_check', 'arquivo do termo com caminho, tipo, tamanho e hash juntos'],
  [
    'service_catalog_items_photo_package_check',
    'pacote de fotos tem fotos incluídas (1 a 1000); extra só no pacote',
  ],
  [
    'quote_items_photo_package_check',
    'item de pacote de fotos tem fotos incluídas (1 a 1000); extra só no pacote',
  ],
  ['finance_entries_gallery_check', 'só a receber nasce de galeria (extras da escolha)'],
];

/**
 * Triggers que recusam UPDATE de propósito (comprovante imutável). No teste dos checks eles
 * ficam desligados dentro da transação desfeita, para o erro que chega ser o do check.
 */
const IMMUTABLE_TRIGGERS: Record<string, readonly string[]> = {
  gallery_submissions: ['gallery_submissions_immutable'],
  // Comercial (G.3.3): versões congeladas, itens e parcelas delas, aceite, signatário e trilha.
  quote_versions: ['quote_versions_guard'],
  contract_versions: ['contract_versions_guard'],
  quote_items: ['quote_items_guard'],
  quote_installments: ['quote_installments_guard'],
  quote_acceptances: ['quote_acceptances_guard'],
  contract_signers: ['contract_signers_guard'],
  commercial_events: ['commercial_events_forbid_update'],
  // Financeiro (H.3.2): recebimento só muda pelo estorno; histórico só de inclusão.
  finance_payments: ['finance_payments_guard'],
  finance_events: ['finance_events_forbid_update'],
  // Fase 5 (ESPEC-FASE-5, C-D9; migration 0020): conferência confirmada não muda.
  post_compliance_checks: ['post_compliance_checks_frozen'],
};

/**
 * Roda `fn` numa transação sempre desfeita, com o trigger de imutabilidade da tabela desligado e os
 * CHECKs de integridade dela retirados (`INTEGRITY_CHECKS`): assim o erro que chega no teste do
 * enum é o do enum, e um valor válido não esbarra na coerência de outra coluna (o título pago
 * exige `paid_cents = amount_cents`, o a pagar exige não ter código). Cada CHECK de integridade é
 * violado no seu próprio teste.
 */
async function inRolledBackTransaction(
  table: string,
  fn: (conn: pg.PoolClient) => Promise<void>,
): Promise<void> {
  const conn = await getPool().connect();
  try {
    await conn.query('begin');
    for (const trigger of IMMUTABLE_TRIGGERS[table] ?? []) {
      await conn.query(`alter table ${quoteIdent(table)} disable trigger ${quoteIdent(trigger)}`);
    }
    const { rows } = await conn.query<{ conname: string }>(
      `select conname from pg_constraint
        where conrelid = $1::regclass and contype = 'c' and conname = any($2::text[])`,
      [`public.${table}`, INTEGRITY_CHECKS.map(([name]) => name)],
    );
    for (const { conname } of rows) {
      await conn.query(`alter table ${quoteIdent(table)} drop constraint ${quoteIdent(conname)}`);
    }
    await fn(conn);
  } finally {
    await conn.query('rollback');
    conn.release();
  }
}

function pgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  while (current instanceof Error) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string') {
      return code;
    }
    current = current.cause;
  }
  return undefined;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, `esperava erro ${code} do Postgres`).toBeDefined();
  expect(pgErrorCode(error)).toBe(code);
}

describe('migrations', () => {
  const freshName = `${testDatabaseName()}_fresh`;
  const adminUrl = () => getEnv().DATABASE_URL;

  async function admin<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  }

  afterAll(async () => {
    await admin((client) =>
      client.query(`DROP DATABASE IF EXISTS ${quoteIdent(freshName)} WITH (FORCE)`),
    );
  });

  it('aplicam do zero num banco vazio e uma segunda execução não muda nada', async () => {
    await admin(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(freshName)} WITH (FORCE)`);
      await client.query(`CREATE DATABASE ${quoteIdent(freshName)}`);
    });
    const freshUrl = withDatabase(adminUrl(), freshName);
    expect(await runMigrations(freshUrl)).toEqual({ applied: true });
    expect(await runMigrations(freshUrl)).toEqual({ applied: true });

    const journal = JSON.parse(
      readFileSync(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: unknown[] };
    const fresh = new pg.Client({ connectionString: freshUrl });
    await fresh.connect();
    try {
      const applied = await fresh.query(
        `select count(*)::int as total from ${quoteIdent(MIGRATIONS_SCHEMA)}.${quoteIdent(MIGRATIONS_TABLE)}`,
      );
      expect(applied.rows[0]?.total).toBe(journal.entries.length);
      const tables = await fresh.query<{ tablename: string }>(
        "select tablename from pg_tables where schemaname = 'public' order by tablename",
      );
      expect(tables.rows.map((row) => row.tablename)).toEqual(EXPECTED_TABLES);
    } finally {
      await fresh.end();
    }
  });

  it('o banco de teste (clonado do modelo) tem exatamente as tabelas de negócio', async () => {
    const tables = await listTables();
    expect(tables).toEqual(EXPECTED_TABLES);
    for (const removed of REMOVED_TABLES) {
      expect(tables).not.toContain(removed);
    }
  });

  it('todo timestamp é timestamptz', async () => {
    const { rows } = await getPool().query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema = 'public' and data_type = 'timestamp without time zone'`,
    );
    expect(rows).toEqual([]);
  });
});

describe('check constraints dos enums', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it.each(ENUM_COLUMNS)(
    '%s.%s aceita exatamente os valores do enum',
    async (table, column, values) => {
      const { rows } = await getPool().query<{ def: string }>(
        `select pg_get_constraintdef(oid) as def from pg_constraint
        where conrelid = $1::regclass and conname = $2 and contype = 'c'`,
        [`public.${table}`, `${table}_${column}_check`],
      );
      expect(rows, `falta o check ${table}_${column}_check`).toHaveLength(1);
      const def = rows[0]?.def ?? '';
      const accepted = [...def.matchAll(/'((?:[^']|'')*)'::text/g)].map((match) => match[1]);
      expect(accepted.sort()).toEqual([...values].sort());
    },
  );

  it('todo CHECK do banco é de enum (ENUM_COLUMNS) ou de integridade registrado (INTEGRITY_CHECKS)', async () => {
    const { rows } = await getPool().query<{ conname: string }>(
      `select conname from pg_constraint c join pg_namespace n on n.oid = c.connamespace
        where n.nspname = 'public' and contype = 'c' order by conname`,
    );
    expect(rows.map((row) => row.conname).sort()).toEqual(
      [
        ...ENUM_COLUMNS.map(([table, column]) => `${table}_${column}_check`),
        ...INTEGRITY_CHECKS.map(([name]) => name),
      ].sort(),
    );
  });

  it('CHECK de integridade nunca usa o nome reservado ao enum e sempre diz por que existe', async () => {
    const { rows } = await getPool().query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns where table_schema = 'public'`,
    );
    const enumShaped = new Set(rows.map((row) => `${row.table_name}_${row.column_name}_check`));
    for (const [name, reason] of INTEGRITY_CHECKS) {
      expect(name).toMatch(/^[a-z_]+_check$/);
      expect(enumShaped.has(name), name).toBe(false);
      expect(reason.length, name).toBeGreaterThan(10);
    }
    expect(new Set(INTEGRITY_CHECKS.map(([name]) => name)).size).toBe(INTEGRITY_CHECKS.length);
  });

  it('recusam valor fora do enum em toda coluna de enum', async () => {
    const db = getDb();
    const client = await createClient();
    const user = await createUser({ role: RoleName.Gestor, clients: [client] });
    const post = await createPost({ clientId: client.id });
    await createInvitation({ clientId: client.id });
    await createSocialAccount({ clientId: client.id });
    await createCloudConnection({ clientId: client.id, userId: user.id });
    await createMediaAsset({ clientId: client.id });
    await createApproval({ post });
    await createApprovalLink({ post });
    await createComment({ post });
    await createTask({ clientId: client.id });
    await db.insert(publishLogs).values({ postId: post.id, stage: PublishStage.Container });
    await db
      .insert(calendarEvents)
      .values({ clientId: client.id, title: 'Reunião de pauta', startsAt: new Date() });
    await db.insert(briefs).values({ clientId: client.id, title: 'Campanha de verão' });
    await db.insert(reportRequests).values({ clientId: client.id, periodStart: '2026-09-01' });

    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    const item = await createGalleryItem({ gallery });
    const { reviewer } = await createGalleryReviewer({ gallery });
    await createGallerySubmission({ gallery, items: [item], reviewerId: reviewer.id });
    await db.insert(galleryComments).values({
      clientId: client.id,
      galleryId: gallery.id,
      itemId: item.id,
      authorName: 'Dra. Ana',
      body: 'Clarear um pouco',
    });
    await db
      .insert(galleryEvents)
      .values({ clientId: client.id, galleryId: gallery.id, kind: GalleryEventKind.Opened });
    await db.insert(galleryDownloads).values({
      clientId: client.id,
      galleryId: gallery.id,
      releaseVersion: 1,
      itemCount: 1,
      estimatedBytes: 1000,
    });

    // Comercial: uma linha por tabela, com os dados que deixam todo valor do enum passar nos
    // outros CHECKs (a parcela tem dias, data e marco; o link tem os três alvos; o aceite tem CPF).
    await db.insert(documentSequences).values({ scope: 'quote', year: 2026, lastValue: 112 });
    await db.insert(commercialSettings).values({
      contractorLegalName: 'RecJota Comunicação Ltda.',
      contractorDocument: '12345678000195',
      defaultConditions: suggestedConditions(),
    });
    await createCatalogItem();
    await createLead({ document: '52998224725', documentKind: 'cpf' });
    const sent = await createSentQuote({
      clientId: client.id,
      installments: [{ dueDays: 10, dueDate: '2027-01-10', milestoneLabel: 'entrega final' }],
    });
    const acceptance = await createQuoteAcceptance({
      quote: sent.quote,
      version: sent.version,
      columns: { reportedChannel: 'whatsapp' },
    });
    const { signers } = await createContract({ quote: sent.quote, acceptance });
    const { link } = await createCommercialLink({
      quote: sent.quote,
      version: sent.version,
      signer: signers[1],
      columns: { revokedReason: 'manual' },
    });
    await createOtpChallenge({ link });
    await createCommercialEvent({ quote: sent.quote });

    // Financeiro: uma linha por tabela com enum (o título a receber com link, cobrança, arquivo e
    // recebimento; a nota; o fee; o histórico).
    const financeAccount = await createFinanceAccount();
    const { recurrence } = await createFinanceRecurrence({ clientId: client.id });
    const financeEntry = await createFinanceEntry({
      clientId: client.id,
      paymentMethod: 'pix',
      recurrenceId: recurrence.id,
    });
    await createFinancePayment({ entry: financeEntry, account: financeAccount, settle: false });
    const financeInvoice = await createFinanceInvoice({ clientId: client.id });
    await createFinanceFile({ invoice: financeInvoice });
    await createFinanceChargeLink({
      entry: financeEntry,
      columns: { revokedAt: new Date(), revokedReason: 'manual' },
    });
    await createFinanceCollectionEvent({ entry: financeEntry });
    await createFinanceEvent();

    // Fase 5: uma linha por tabela nova com enum (o termo e a conferência do cliente de sempre; a
    // conferência em rascunho, que o gatilho deixa mudar).
    await createApprovalGuest({ clientId: client.id });
    await createContentIdea({ clientId: client.id });
    const materialRequest = await createMaterialRequest({ clientId: client.id, state: 'open' });
    await createMaterialRequestItem({ request: materialRequest });
    await createClientComplianceProfile({ clientId: client.id });
    await createPostComplianceCheck({ post });
    await createImageConsent({ clientId: client.id });

    for (const [table, column, values] of ENUM_COLUMNS) {
      const target = `${quoteIdent(table)} set ${quoteIdent(column)}`;
      await inRolledBackTransaction(table, async (conn) => {
        await expectPgError(conn.query(`update ${target} = 'valor-fora-do-enum'`), '23514');
      });
      for (const value of values) {
        // Cada valor válido passa no check (dentro de transação desfeita no fim).
        await inRolledBackTransaction(table, async (conn) => {
          const result = await conn.query(`update ${target} = $1`, [value]);
          expect(result.rowCount, `${table}.${column} = ${value}`).toBeGreaterThan(0);
        });
      }
    }
  });

  it('o Drizzle também recusa: o erro chega como violação de check', async () => {
    const client = await createClient();
    await expectPgError(
      getDb()
        .insert(posts)
        .values({
          clientId: client.id,
          type: PostType.FeedImage,
          status: 'publicado' as PostStatus,
        }),
      '23514',
    );
  });
});

describe('unicidades e chaves estrangeiras', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('toda chave estrangeira tem índice que começa por ela (o InnoDB os criava sozinho)', async () => {
    // Sem índice, todo ON DELETE CASCADE/SET NULL varre a tabela filha e as
    // consultas por FK viram varredura completa (ARQUITETURA §3.1). Índice
    // parcial não conta; FK de várias colunas compara o prefixo inteiro.
    const { rows } = await getPool().query<{ tabela: string; colunas: string }>(
      `select c.conrelid::regclass::text as tabela,
              (select string_agg(a.attname, ', ' order by k.ord)
                 from unnest(c.conkey) with ordinality as k(attnum, ord)
                 join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as colunas
         from pg_constraint c
        where c.contype = 'f'
          and c.connamespace = 'public'::regnamespace
          and not exists (
            select 1 from pg_index i
             where i.indrelid = c.conrelid
               and i.indpred is null
               and i.indisvalid
               and (string_to_array(i.indkey::text, ' ')::int2[])[1:array_length(c.conkey, 1)] = c.conkey
          )
        order by 1, 2`,
    );
    expect(rows).toEqual([]);
  });

  it('system_heartbeats com as colunas do Laravel: name único, last_run_at, last_duration_ms e last_message nulos, last_status com padrão "ok", timestamps (CLIENTES-048)', async () => {
    const { rows } = await getPool().query<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `select column_name, data_type, is_nullable, column_default
         from information_schema.columns
        where table_schema = 'public' and table_name = 'system_heartbeats'
        order by ordinal_position`,
    );
    expect(rows.map((row) => [row.column_name, row.data_type, row.is_nullable])).toEqual([
      ['id', 'bigint', 'NO'],
      ['name', 'text', 'NO'],
      ['last_run_at', 'timestamp with time zone', 'YES'],
      // `unsignedInteger` do Laravel → integer; `string(16)` → text (§3.1).
      ['last_duration_ms', 'integer', 'YES'],
      ['last_status', 'text', 'NO'],
      ['last_message', 'text', 'YES'],
      ['created_at', 'timestamp with time zone', 'NO'],
      ['updated_at', 'timestamp with time zone', 'NO'],
    ]);
    expect(rows.find((row) => row.column_name === 'last_status')?.column_default).toBe(
      "'ok'::text",
    );
    await getDb().insert(systemHeartbeats).values({ name: 'scheduler' });
    const [row] = await getDb().select().from(systemHeartbeats);
    expect(row).toMatchObject({
      name: 'scheduler',
      lastRunAt: null,
      lastDurationMs: null,
      lastStatus: 'ok',
      lastMessage: null,
    });
    await expectPgError(getDb().insert(systemHeartbeats).values({ name: 'scheduler' }), '23505');
  });

  it('e-mail é único sem diferenciar maiúsculas', async () => {
    await createUser({ email: 'ana@agencia.test' });
    await expectPgError(createUser({ email: 'Ana@Agencia.TEST' }), '23505');
  });

  it('configuração da agência (client_id nulo) existe uma vez por chave', async () => {
    const db = getDb();
    await db.insert(settings).values({ key: 'agency.name', value: 'Agência', clientId: null });
    await expectPgError(
      db.insert(settings).values({ key: 'agency.name', value: 'Outra', clientId: null }),
      '23505',
    );
    const client = await createClient();
    await db
      .insert(settings)
      .values({ key: 'agency.name', value: 'Do cliente', clientId: client.id });
  });

  it('excluir o cliente apaga os dados dele; excluir o usuário só desvincula a autoria', async () => {
    const db = getDb();
    const client = await createClient({ settings: true });
    const author = await createUser({ role: RoleName.Criador, clients: [client] });
    const post = await createPost({ clientId: client.id, createdBy: author.id });
    await createComment({ post, userId: author.id });

    await db.delete(users).where(eq(users.id, author.id));
    const [kept] = await db.select().from(posts).where(eq(posts.id, post.id));
    expect(kept?.createdBy).toBeNull();

    await getPool().query('delete from clients where id = $1', [client.id]);
    for (const table of ['posts', 'comments', 'client_settings', 'client_user']) {
      const { rows } = await getPool().query(`select count(*)::int as total from ${table}`);
      expect(rows[0]?.total, table).toBe(0);
    }
  });

  it('ulid só nas 15 tabelas dos models com HasUlidKey: NOT NULL, único no banco e gerado na criação (AUTH-087)', async () => {
    // `comments.ulid` (ESPEC-FASE-5, V-D14) é anulável e tem o teste próprio no fim do arquivo.
    const withUlid = (Object.values(schema) as unknown[]).flatMap((value) =>
      is(value, PgTable) &&
      'ulid' in getTableColumns(value) &&
      !WEBAPP_ULID_TABLES.includes(getTableName(value)) &&
      getTableName(value) !== 'comments'
        ? [value]
        : [],
    );
    expect(withUlid.map((table) => getTableName(table)).sort()).toEqual([
      'approval_links',
      'briefs',
      'calendar_events',
      'campaigns',
      'clients',
      'cloud_connections',
      'hashtag_sets',
      'invitations',
      'media_assets',
      'media_folders',
      'posts',
      'reports',
      'social_accounts',
      'tasks',
      'users',
    ]);
    for (const table of withUlid) {
      const name = getTableName(table);
      const column = (getTableColumns(table) as Record<string, PgColumn>).ulid;
      const first = column?.defaultFn?.();
      const second = column?.defaultFn?.();
      expect(first, name).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(second, name).not.toBe(first);

      const { rows } = await getPool().query<{ nullable: string; unique: boolean }>(
        `select c.is_nullable as nullable,
                exists (
                  select 1 from pg_index i
                  join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
                  where i.indrelid = $1::regclass and i.indisunique and i.indnatts = 1
                    and a.attname = 'ulid'
                ) as unique
           from information_schema.columns c
          where c.table_schema = current_schema() and c.table_name = $2 and c.column_name = 'ulid'`,
        [name, name],
      );
      expect(rows, name).toEqual([{ nullable: 'NO', unique: true }]);
    }
  });

  it('as tabelas só do webapp com registro em URL também têm ulid NOT NULL, único e gerado na criação (ESPEC-FASES-2-4 A.3)', async () => {
    const tables = (Object.values(schema) as unknown[]).flatMap((value) =>
      is(value, PgTable) && WEBAPP_ULID_TABLES.includes(getTableName(value)) ? [value] : [],
    );
    expect(tables.map((table) => getTableName(table)).sort()).toEqual([...WEBAPP_ULID_TABLES]);
    for (const table of tables) {
      const name = getTableName(table);
      const column = (getTableColumns(table) as Record<string, PgColumn>).ulid;
      expect(column, name).toBeDefined();
      const first = column?.defaultFn?.();
      expect(first, name).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(column?.defaultFn?.(), name).not.toBe(first);
      const { rows } = await getPool().query<{ nullable: string; unique: boolean }>(
        `select c.is_nullable as nullable,
                exists (
                  select 1 from pg_index i
                  join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
                  where i.indrelid = $1::regclass and i.indisunique and i.indnatts = 1
                    and a.attname = 'ulid'
                ) as unique
           from information_schema.columns c
          where c.table_schema = current_schema() and c.table_name = $2 and c.column_name = 'ulid'`,
        [name, name],
      );
      expect(rows, name).toEqual([{ nullable: 'NO', unique: true }]);
    }
  });

  it('o id interno é gerado pelo banco e o ulid é preenchido na criação', async () => {
    const client = await createClient();
    expect(client.id).toBeGreaterThan(0);
    expect(client.ulid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    await expectPgError(
      getDb().execute(sql`insert into clients (id, ulid, name) values (999, 'x', 'Manual')`),
      '428C9',
    );
  });
});

describe('módulos e papel na aprovação (ESPEC-FASE-5, migration 0017)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  /** O CHECK que recusou (código 23514 e o nome da constraint). */
  async function expectCheck(promise: Promise<unknown>, constraint: string): Promise<void> {
    const error = await promise.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error, `esperava a violação de ${constraint}`).toBeDefined();
    expect(pgErrorCode(error)).toBe('23514');
    let current: unknown = error;
    let name: unknown;
    while (current instanceof Error && name === undefined) {
      name = (current as { constraint?: unknown }).constraint;
      current = current.cause;
    }
    expect(name).toBe(constraint);
  }

  const setModules = (table: 'users' | 'invitations', id: number, literal: string) =>
    getDb().execute(sql.raw(`update ${table} set modules = ${literal} where id = ${id}`));

  it('linhas existentes ficam nulas (nulo = todos os módulos que o papel permite)', async () => {
    const client = await createClient();
    const user = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const { invitation } = await createInvitation();
    expect(user.modules).toBeNull();
    expect(invitation.modules).toBeNull();
    const [link] = await getDb()
      .select({ approvalRole: clientUser.approvalRole, approvalEmails: clientUser.approvalEmails })
      .from(clientUser)
      .where(eq(clientUser.userId, user.id));
    expect(link).toEqual({ approvalRole: null, approvalEmails: null });
  });

  for (const table of ['users', 'invitations'] as const) {
    it(`${table}: lista vazia, módulo fora do catálogo e dependência faltando violam ${table}_modules_valid_check`, async () => {
      const id =
        table === 'users'
          ? (await createUser({ role: RoleName.Gestor })).id
          : (await createInvitation({ role: RoleName.Gestor })).invitation.id;
      for (const literal of [
        `'{}'::text[]`,
        `ARRAY['xyz']`,
        `ARRAY['aprovacoes']`,
        `ARRAY['campanhas','galerias']`,
      ]) {
        await expectCheck(setModules(table, id, literal), `${table}_modules_valid_check`);
      }
      await setModules(table, id, `ARRAY['conteudo','aprovacoes','campanhas']`);
      await setModules(table, id, 'NULL');
    });

    it(`${table}: usuário do cliente só com módulos do portal (${table}_modules_audience_check)`, async () => {
      const id =
        table === 'users'
          ? (await createUser({ role: RoleName.ClientAdmin })).id
          : (
              await createInvitation({
                role: RoleName.ClientAdmin,
                type: UserType.Client,
                clientId: (await createClient()).id,
              })
            ).invitation.id;
      for (const module of ['clientes', 'biblioteca', 'tarefas', 'integracoes', 'configuracoes']) {
        await expectCheck(
          setModules(table, id, `ARRAY['conteudo','${module}']`),
          `${table}_modules_audience_check`,
        );
      }
      await setModules(table, id, `ARRAY['conteudo','aprovacoes','galerias','briefings']`);
      // A agência pode ter módulo da agência.
      const agencyId =
        table === 'users'
          ? (await createUser({ role: RoleName.Criador })).id
          : (await createInvitation({ role: RoleName.Criador })).invitation.id;
      await setModules(table, agencyId, `ARRAY['biblioteca']`);
    });

    it(`${table}: proprietário nunca restrito (${table}_modules_owner_check)`, async () => {
      const id =
        table === 'users'
          ? (await createUser({ role: RoleName.Owner })).id
          : (await createInvitation({ role: RoleName.Owner })).invitation.id;
      await expectCheck(setModules(table, id, `ARRAY['clientes']`), `${table}_modules_owner_check`);
      // Promover a owner quem tem lista também é recusado (a troca grava nulo junto, P-D11).
      const restricted =
        table === 'users'
          ? (await createUser({ role: RoleName.Admin, modules: ['clientes'] })).id
          : (await createInvitation({ role: RoleName.Admin, modules: ['clientes'] })).invitation.id;
      await expectCheck(
        getDb().execute(sql.raw(`update ${table} set role = 'owner' where id = ${restricted}`)),
        `${table}_modules_owner_check`,
      );
      await getDb().execute(
        sql.raw(`update ${table} set role = 'owner', modules = NULL where id = ${restricted}`),
      );
    });
  }

  it('client_user: papel na aprovação fora do enum é recusado; e-mail aceita nulo, sim e não', async () => {
    const client = await createClient();
    const user = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    await expectCheck(
      getDb().execute(
        sql`update client_user set approval_role = 'aprova' where user_id = ${user.id}`,
      ),
      'client_user_approval_role_check',
    );
    for (const value of [true, false, null]) {
      await getDb()
        .update(clientUser)
        .set({ approvalRole: 'follower', approvalEmails: value })
        .where(eq(clientUser.userId, user.id));
    }
  });
});

describe('Fase 5: CHECKs de integridade, gatilhos e comments.ulid (ESPEC-FASE-5, B.1; migrations 0018 a 0021)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  interface Fixture {
    clientId: number;
    ideaId: number;
    requestId: number;
    mediaItemId: number;
    commentId: number;
    approvalId: number;
    profileId: number;
    checkId: number;
    consentId: number;
    catalogItemId: number;
    draftQuoteItemId: number;
    payableEntryId: number;
  }

  async function fixture(): Promise<Fixture> {
    const client = await createClient({ settings: true });
    const post = await createPost({ clientId: client.id });
    const idea = await createContentIdea({ clientId: client.id, month: '2026-04' });
    const request = await createMaterialRequest({ clientId: client.id });
    const mediaItem = await createMaterialRequestItem({ request });
    const comment = await createComment({ post });
    const approval = await createApproval({ post });
    const profile = await createClientComplianceProfile({ clientId: client.id });
    const check = await createPostComplianceCheck({ post });
    const consent = await createImageConsent({ clientId: client.id });
    const catalog = await createCatalogItem();
    const draftQuote = await createQuote();
    const draft = await createQuoteVersion({ quote: draftQuote });
    const payable = await createFinanceEntry({ direction: 'payable' });
    return {
      clientId: client.id,
      ideaId: idea.id,
      requestId: request.id,
      mediaItemId: mediaItem.id,
      commentId: comment.id,
      approvalId: approval.id,
      profileId: profile.id,
      checkId: check.id,
      consentId: consent.id,
      catalogItemId: catalog.id,
      draftQuoteItemId: draft.items[0]?.id ?? 0,
      payableEntryId: payable.id,
    };
  }

  /** Cada CHECK de integridade novo, com o comando que o viola numa linha válida da fixture. */
  const VIOLATIONS: Record<string, (f: Fixture) => [string, unknown[]]> = {
    content_ideas_month_format_check: (f) => [
      "update content_ideas set month = '2026-13' where id = $1",
      [f.ideaId],
    ],
    content_ideas_planned_date_format_check: (f) => [
      // Data válida, mas de outro mês que o do tema (2026-04).
      "update content_ideas set planned_date = '2026-05-10' where id = $1",
      [f.ideaId],
    ],
    content_ideas_decision_coherence_check: (f) => [
      "update content_ideas set status = 'approved' where id = $1",
      [f.ideaId],
    ],
    content_ideas_sent_check: (f) => [
      "update content_ideas set status = 'awaiting_client' where id = $1",
      [f.ideaId],
    ],
    material_requests_due_on_format_check: (f) => [
      "update material_requests set due_on = '12/03/2026' where id = $1",
      [f.requestId],
    ],
    material_requests_status_coherence_check: (f) => [
      "update material_requests set status = 'open' where id = $1",
      [f.requestId],
    ],
    material_request_items_text_check: (f) => [
      "update material_request_items set response_text = 'Segue o texto' where id = $1",
      [f.mediaItemId],
    ],
    comments_timecode_check: (f) => [
      'update comments set timecode_ms = 10800001 where id = $1',
      [f.commentId],
    ],
    approvals_round_excluded_check: (f) => [
      'update approvals set round_excluded_at = now() where id = $1',
      [f.approvalId],
    ],
    client_settings_revision_rounds_range_check: (f) => [
      'update client_settings set revision_rounds_limit = $2 where client_id = $1',
      [f.clientId, QUOTE_LIMITS.revisionRoundsMax + 1],
    ],
    client_compliance_profiles_uf_format_check: (f) => [
      "update client_compliance_profiles set crm_state = 'pe' where id = $1",
      [f.profileId],
    ],
    post_compliance_checks_version_check: (f) => [
      'update post_compliance_checks set post_version = 0 where id = $1',
      [f.checkId],
    ],
    post_compliance_checks_confirmed_pair_check: (f) => [
      "update post_compliance_checks set status = 'confirmed' where id = $1",
      [f.checkId],
    ],
    image_consents_minor_guardian_check: (f) => [
      'update image_consents set subject_is_minor = true where id = $1',
      [f.consentId],
    ],
    image_consents_channels_array_check: (f) => [
      "update image_consents set channels = '[]'::jsonb where id = $1",
      [f.consentId],
    ],
    image_consents_valid_range_check: (f) => [
      'update image_consents set valid_until = signed_on - 1 where id = $1',
      [f.consentId],
    ],
    image_consents_file_set_check: (f) => [
      'update image_consents set file_mime = null where id = $1',
      [f.consentId],
    ],
    service_catalog_items_photo_package_check: (f) => [
      'update service_catalog_items set photos_included = 10 where id = $1',
      [f.catalogItemId],
    ],
    quote_items_photo_package_check: (f) => [
      'update quote_items set photos_included = 10 where id = $1',
      [f.draftQuoteItemId],
    ],
    finance_entries_gallery_check: (f) => [
      // O CHECK roda antes da chave estrangeira: o id não precisa existir.
      'update finance_entries set gallery_id = 999999 where id = $1',
      [f.payableEntryId],
    ],
  };

  /** Os CHECKs de integridade registrados pela Fase 5 (a fatia nova de INTEGRITY_CHECKS). */
  const PHASE5_CHECKS = INTEGRITY_CHECKS.slice(
    INTEGRITY_CHECKS.findIndex(([name]) => name === 'content_ideas_month_format_check'),
  ).map(([name]) => name);

  it('cada CHECK de integridade novo tem um caso de violação aqui (nenhum fica sem teste)', () => {
    expect(PHASE5_CHECKS.length).toBe(20);
    expect(Object.keys(VIOLATIONS).sort()).toEqual([...PHASE5_CHECKS].sort());
  });

  it.each(Object.keys(VIOLATIONS))('%s recusa a linha que o viola (23514)', async (name) => {
    const ids = await fixture();
    const [statement, values] = VIOLATIONS[name]?.(ids) ?? ['', []];
    const error = await getPool()
      .query(statement, values)
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error, `esperava a violação de ${name}`).toBeDefined();
    expect(pgErrorCode(error)).toBe('23514');
    expect((error as { constraint?: string }).constraint).toBe(name);
  });

  it('a fixture passa em todos os CHECKs (o caso válido de cada um)', async () => {
    const f = await fixture();
    await getPool().query("update content_ideas set planned_date = '2026-04-30' where id = $1", [
      f.ideaId,
    ]);
    await getPool().query('update comments set timecode_ms = 0 where id = $1', [f.commentId]);
    await getPool().query('update comments set timecode_ms = 10800000 where id = $1', [
      f.commentId,
    ]);
    for (const limit of [0, QUOTE_LIMITS.revisionRoundsMax, null]) {
      await getPool().query(
        'update client_settings set revision_rounds_limit = $2 where client_id = $1',
        [f.clientId, limit],
      );
    }
    await getPool().query(
      "update service_catalog_items set unit = 'pacote_fotos', photos_included = 30, extra_photo_cents = 2500 where id = $1",
      [f.catalogItemId],
    );
    await getPool().query(
      "update image_consents set subject_is_minor = true, guardian_name_encrypted = 'cifrado' where id = $1",
      [f.consentId],
    );
  });

  it('o teto do limite de rodadas no banco é o mesmo QUOTE_LIMITS.revisionRoundsMax do orçamento', async () => {
    const { rows } = await getPool().query<{ def: string }>(
      `select pg_get_constraintdef(oid) as def from pg_constraint
        where conname = 'client_settings_revision_rounds_range_check'`,
    );
    // O Postgres reescreve `between 0 and 20` como `>= 0 AND <= 20`.
    expect(rows[0]?.def).toContain(`>= 0`);
    expect(rows[0]?.def).toContain(`<= ${QUOTE_LIMITS.revisionRoundsMax})`);
  });

  it('conferência confirmada não muda (post_compliance_checks_frozen): só as autorias podem ficar nulas', async () => {
    const author = await createUser({ role: RoleName.Gestor });
    const check = await createPostComplianceCheck({
      state: 'confirmed',
      confirmedBy: author.id,
      createdBy: author.id,
    });
    for (const statement of [
      "update post_compliance_checks set status = 'draft', confirmed_at = null, confirmed_by_name = null where id = $1",
      'update post_compliance_checks set detected_terms = \'["cura"]\'::jsonb where id = $1',
      "update post_compliance_checks set answers = '{}'::jsonb where id = $1",
      "update post_compliance_checks set content_sha256 = 'outro' where id = $1",
      'update post_compliance_checks set post_version = post_version + 1 where id = $1',
    ]) {
      const error = await getPool()
        .query(statement, [check.id])
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(pgErrorCode(error), statement).toBe('P0001');
      expect((error as Error).message).toContain('Conferência confirmada não muda');
    }
    // A conta apagada solta as autorias (SET NULL das chaves estrangeiras).
    await getDb().delete(users).where(eq(users.id, author.id));
    const { rows } = await getPool().query(
      'select confirmed_by, created_by, status from post_compliance_checks where id = $1',
      [check.id],
    );
    expect(rows[0]).toEqual({ confirmed_by: null, created_by: null, status: 'confirmed' });
    // O rascunho muda à vontade.
    const draft = await createPostComplianceCheck();
    await getPool().query(
      'update post_compliance_checks set answers = \'{"v":1}\'::jsonb, post_version = 2 where id = $1',
      [draft.id],
    );
  });

  it('termo e mídia do vínculo são do mesmo cliente do vínculo (image_consent_media_same_client)', async () => {
    const client = await createClient();
    const other = await createClient();
    const consent = await createImageConsent({ clientId: client.id });
    const mine = await createMediaAsset({ clientId: client.id });
    const theirs = await createMediaAsset({ clientId: other.id });
    const link = await linkImageConsentMedia({ consent, mediaAsset: mine });
    const refused = async (statement: string, values: unknown[]) => {
      const error = await getPool()
        .query(statement, values)
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(pgErrorCode(error), statement).toBe('P0001');
      expect((error as Error).message).toContain('mesmo cliente');
    };
    // Mídia de outro cliente.
    await refused(
      `insert into image_consent_media (client_id, image_consent_id, media_asset_id)
       values ($1, $2, $3)`,
      [client.id, consent.id, theirs.id],
    );
    // Vínculo com client_id diferente do termo e da mídia.
    await refused(
      `insert into image_consent_media (client_id, image_consent_id, media_asset_id)
       values ($1, $2, $3)`,
      [other.id, consent.id, mine.id],
    );
    // UPDATE que troca a mídia por outra de outro cliente.
    await refused('update image_consent_media set media_asset_id = $2 where id = $1', [
      link.id,
      theirs.id,
    ]);
  });

  it('comments.ulid: preenchido na criação pelo app, anulável na linha antiga e único quando existe', async () => {
    const client = await createClient();
    const post = await createPost({ clientId: client.id });
    const created = await createComment({ post });
    expect(created.ulid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    // Duas linhas antigas sem ulid convivem (índice único parcial).
    for (let i = 0; i < 2; i += 1) {
      await getPool().query(
        `insert into comments (client_id, commentable_type, commentable_id, body)
         values ($1, 'post', $2, 'linha antiga')`,
        [client.id, post.id],
      );
    }
    const error = await getPool()
      .query(
        `insert into comments (ulid, client_id, commentable_type, commentable_id, body)
         values ($1, $2, 'post', $3, 'repetido')`,
        [created.ulid, client.id, post.id],
      )
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(pgErrorCode(error)).toBe('23505');
    const { rows } = await getPool().query<{ nullable: string }>(
      `select is_nullable as nullable from information_schema.columns
        where table_schema = current_schema() and table_name = 'comments' and column_name = 'ulid'`,
    );
    expect(rows).toEqual([{ nullable: 'YES' }]);
  });

  it('colunas novas em tabelas antigas: linhas existentes ficam com o padrão', async () => {
    const client = await createClient({ settings: true });
    const post = await createPost({ clientId: client.id });
    const media = await createMediaAsset({ clientId: client.id });
    const link = await createApprovalLink({ post });
    const gallery = await createGallery({ clientId: client.id });
    const read = async (statement: string, id: number) =>
      (await getPool().query(statement, [id])).rows[0];
    expect(
      await read(
        'select content_plan_required, revision_rounds_limit from client_settings where client_id = $1',
        client.id,
      ),
    ).toEqual({ content_plan_required: false, revision_rounds_limit: null });
    expect(await read('select patient_presence from media_assets where id = $1', media.id)).toEqual(
      { patient_presence: 'unknown' },
    );
    expect(await read('select access from approval_links where id = $1', link.link.id)).toEqual({
      access: 'decide',
    });
    expect(
      await read(
        'select package_source, retention_hold, purge_notice_stage from galleries where id = $1',
        gallery.id,
      ),
    ).toEqual({ package_source: 'custom', retention_hold: false, purge_notice_stage: 0 });
  });
});
