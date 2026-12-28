import 'server-only';
import type { BasicPolicy } from '../policy';
import { approvalPolicy } from './approval';
import { approvalGuestPolicy } from './approval-guest';
import { approvalLinkPolicy } from './approval-link';
import { briefPolicy } from './brief';
import { calendarEventPolicy } from './calendar-event';
import { campaignPolicy } from './campaign';
import { clientPolicy } from './client';
import { clientCompliancePolicy } from './client-compliance';
import { clientSettingPolicy } from './client-setting';
import { cloudConnectionPolicy } from './cloud-connection';
import { commentPolicy } from './comment';
import { commercialLeadPolicy } from './commercial-lead';
import { commercialLinkPolicy } from './commercial-link';
import { commercialSettingsPolicy } from './commercial-settings';
import { contentIdeaPolicy } from './content-idea';
import { contractPolicy } from './contract';
import { contractSignerPolicy } from './contract-signer';
import { contractVersionPolicy } from './contract-version';
import { financeAccountPolicy } from './finance-account';
import { financeCategoryPolicy } from './finance-category';
import { financeChargeLinkPolicy } from './finance-charge-link';
import { financeClientProfilePolicy } from './finance-client-profile';
import { financeCollectionEventPolicy } from './finance-collection-event';
import { financeEntryPolicy } from './finance-entry';
import { financeFilePolicy } from './finance-file';
import { financeInvoicePolicy } from './finance-invoice';
import { financePaymentPolicy } from './finance-payment';
import { financeRecurrencePolicy } from './finance-recurrence';
import { galleryPolicy } from './gallery';
import { galleryCommentPolicy } from './gallery-comment';
import { galleryDownloadPolicy } from './gallery-download';
import { galleryItemPolicy } from './gallery-item';
import { galleryReviewerPolicy } from './gallery-reviewer';
import { gallerySubmissionPolicy } from './gallery-submission';
import { hashtagSetPolicy } from './hashtag-set';
import { imageConsentPolicy } from './image-consent';
import { invitationPolicy } from './invitation';
import { materialRequestPolicy } from './material-request';
import { materialRequestItemPolicy } from './material-request-item';
import { mediaAssetPolicy } from './media-asset';
import { mediaFolderPolicy } from './media-folder';
import { metricAccountDailyPolicy } from './metric-account-daily';
import { metricPostPolicy } from './metric-post';
import { postPolicy } from './post';
import { postCompliancePolicy } from './post-compliance';
import { postMediaPolicy } from './post-media';
import { postVersionPolicy } from './post-version';
import { publishLogPolicy } from './publish-log';
import { publishingQuotaPolicy } from './publishing-quota';
import { quotePolicy } from './quote';
import { quoteVersionPolicy } from './quote-version';
import { reportPolicy } from './report';
import { serviceCatalogItemPolicy } from './service-catalog-item';
import { settingPolicy } from './setting';
import { socialAccountPolicy } from './social-account';
import { systemHeartbeatPolicy } from './system-heartbeat';
import { taskPolicy } from './task';
import { userPolicy } from './user';

export type * from './records';
/**
 * Uma policy por model do Laravel (as 26 de ../app/Policies), todas com
 * viewAny/view/create/update/delete e as ações extras de lá, mais as policies das entidades que
 * só o webapp tem (galerias na Fase 2, comercial na Fase 3, financeiro na Fase 4; ESPEC-FASES-2-4,
 * A.2; pessoas da aprovação, pauta, pedidos de material, CFM e termos na Fase 5, ESPEC-FASE-5, A.7). Uso:
 *
 *   assertCan(ctx, postPolicy, 'update', post);          // lança ForbiddenError
 *   if (can(ctx, commentPolicy, 'createInternal')) ...
 */
export {
  approvalGuestPolicy,
  approvalLinkPolicy,
  approvalPolicy,
  briefPolicy,
  calendarEventPolicy,
  campaignPolicy,
  clientCompliancePolicy,
  clientPolicy,
  clientSettingPolicy,
  cloudConnectionPolicy,
  commentPolicy,
  commercialLeadPolicy,
  commercialLinkPolicy,
  commercialSettingsPolicy,
  contentIdeaPolicy,
  contractPolicy,
  contractSignerPolicy,
  contractVersionPolicy,
  financeAccountPolicy,
  financeCategoryPolicy,
  financeChargeLinkPolicy,
  financeClientProfilePolicy,
  financeCollectionEventPolicy,
  financeEntryPolicy,
  financeFilePolicy,
  financeInvoicePolicy,
  financePaymentPolicy,
  financeRecurrencePolicy,
  galleryCommentPolicy,
  galleryDownloadPolicy,
  galleryItemPolicy,
  galleryPolicy,
  galleryReviewerPolicy,
  gallerySubmissionPolicy,
  hashtagSetPolicy,
  imageConsentPolicy,
  invitationPolicy,
  materialRequestItemPolicy,
  materialRequestPolicy,
  mediaAssetPolicy,
  mediaFolderPolicy,
  metricAccountDailyPolicy,
  metricPostPolicy,
  postCompliancePolicy,
  postMediaPolicy,
  postPolicy,
  postVersionPolicy,
  publishingQuotaPolicy,
  publishLogPolicy,
  quotePolicy,
  quoteVersionPolicy,
  reportPolicy,
  serviceCatalogItemPolicy,
  settingPolicy,
  socialAccountPolicy,
  systemHeartbeatPolicy,
  taskPolicy,
  userPolicy,
};

export interface PolicyEntry {
  /** Model do Laravel correspondente (../app/Models). */
  model: string;
  policy: BasicPolicy;
}

/**
 * Tabela do banco → policy. O teste de cobertura (equivalente ao
 * PolicyCoverageTest) exige uma entrada para toda tabela de negócio.
 */
export const POLICIES_BY_TABLE = Object.freeze({
  approval_links: { model: 'ApprovalLink', policy: approvalLinkPolicy },
  approvals: { model: 'Approval', policy: approvalPolicy },
  briefs: { model: 'Brief', policy: briefPolicy },
  calendar_events: { model: 'CalendarEvent', policy: calendarEventPolicy },
  campaigns: { model: 'Campaign', policy: campaignPolicy },
  client_settings: { model: 'ClientSetting', policy: clientSettingPolicy },
  clients: { model: 'Client', policy: clientPolicy },
  cloud_connections: { model: 'CloudConnection', policy: cloudConnectionPolicy },
  comments: { model: 'Comment', policy: commentPolicy },
  hashtag_sets: { model: 'HashtagSet', policy: hashtagSetPolicy },
  invitations: { model: 'Invitation', policy: invitationPolicy },
  media_assets: { model: 'MediaAsset', policy: mediaAssetPolicy },
  media_folders: { model: 'MediaFolder', policy: mediaFolderPolicy },
  metrics_account_daily: { model: 'MetricAccountDaily', policy: metricAccountDailyPolicy },
  metrics_post: { model: 'MetricPost', policy: metricPostPolicy },
  post_media: { model: 'PostMedia', policy: postMediaPolicy },
  post_versions: { model: 'PostVersion', policy: postVersionPolicy },
  posts: { model: 'Post', policy: postPolicy },
  publish_logs: { model: 'PublishLog', policy: publishLogPolicy },
  publishing_quotas: { model: 'PublishingQuota', policy: publishingQuotaPolicy },
  reports: { model: 'Report', policy: reportPolicy },
  settings: { model: 'Setting', policy: settingPolicy },
  social_accounts: { model: 'SocialAccount', policy: socialAccountPolicy },
  system_heartbeats: { model: 'SystemHeartbeat', policy: systemHeartbeatPolicy },
  tasks: { model: 'Task', policy: taskPolicy },
  users: { model: 'User', policy: userPolicy },
} satisfies Record<string, PolicyEntry>);

/** Policy de uma entidade que só o webapp tem (sem `model`: conceito do Laravel). */
export interface WebappPolicyEntry {
  policy: BasicPolicy;
}

/**
 * Tabela do banco → policy, para as entidades que só o webapp tem (ESPEC-FASES-2-4, A.2).
 * `POLICIES_BY_TABLE` continua sendo só o espelho dos 26 models do Laravel; as Fases 3 e 4
 * acrescentam aqui as suas.
 */
export const WEBAPP_POLICIES_BY_TABLE = Object.freeze({
  galleries: { policy: galleryPolicy },
  gallery_comments: { policy: galleryCommentPolicy },
  gallery_downloads: { policy: galleryDownloadPolicy },
  gallery_items: { policy: galleryItemPolicy },
  gallery_reviewers: { policy: galleryReviewerPolicy },
  gallery_submissions: { policy: gallerySubmissionPolicy },
  // Comercial (Fase 3, G.4).
  commercial_settings: { policy: commercialSettingsPolicy },
  service_catalog_items: { policy: serviceCatalogItemPolicy },
  commercial_leads: { policy: commercialLeadPolicy },
  quotes: { policy: quotePolicy },
  quote_versions: { policy: quoteVersionPolicy },
  contracts: { policy: contractPolicy },
  contract_versions: { policy: contractVersionPolicy },
  contract_signers: { policy: contractSignerPolicy },
  commercial_links: { policy: commercialLinkPolicy },
  // Financeiro (Fase 4, H.4).
  finance_accounts: { policy: financeAccountPolicy },
  finance_categories: { policy: financeCategoryPolicy },
  finance_client_profiles: { policy: financeClientProfilePolicy },
  finance_recurrences: { policy: financeRecurrencePolicy },
  finance_entries: { policy: financeEntryPolicy },
  finance_payments: { policy: financePaymentPolicy },
  finance_invoices: { policy: financeInvoicePolicy },
  finance_files: { policy: financeFilePolicy },
  finance_charge_links: { policy: financeChargeLinkPolicy },
  finance_collection_events: { policy: financeCollectionEventPolicy },
  // Fase 5 (ESPEC-FASE-5, A.7; trilha F0).
  approval_guests: { policy: approvalGuestPolicy },
  content_ideas: { policy: contentIdeaPolicy },
  material_requests: { policy: materialRequestPolicy },
  material_request_items: { policy: materialRequestItemPolicy },
  client_compliance_profiles: { policy: clientCompliancePolicy },
  post_compliance_checks: { policy: postCompliancePolicy },
  image_consents: { policy: imageConsentPolicy },
} satisfies Record<string, WebappPolicyEntry>);

/**
 * As tabelas do webapp das Fases 2 a 4 que ficam sem policy, e por quê (entram também em
 * `TABLES_WITHOUT_POLICY`). O teste de cobertura soma estas à contagem: uma tabela nova sem
 * registro continua quebrando o teste.
 */
export const WEBAPP_TABLES_WITHOUT_POLICY = Object.freeze({
  gallery_selection_items: 'a escolha; quem decide é a GalleryPolicy (decide/share)',
  gallery_suggestions: 'sugestão; GalleryPolicy (suggest)',
  gallery_events: 'atividade; GalleryPolicy (viewActivity)',
  // Comercial (Fase 3, G.4).
  document_sequences:
    'contador da numeração; só os casos de uso que numeram leem e gravam (compartilhada com a Fase 4)',
  quote_items: 'item da versão; lido e gravado pela QuoteVersionPolicy (view/update)',
  quote_installments: 'parcela da versão; lida e gravada pela QuoteVersionPolicy (view/update)',
  commercial_otp_challenges:
    'desafio do código por e-mail; só os casos de uso de aceite e assinatura leem e gravam',
  quote_acceptances: 'evidência, lida pela view do pai (QuotePolicy)',
  commercial_events: 'trilha imutável, lida pelo viewTrail do pai (QuotePolicy, ContractPolicy)',
  // Financeiro (Fase 4, H.4).
  finance_recurrence_amounts:
    'linha filha do fee: lida e gravada só pelo caso de uso do fee, que já checa a FinanceRecurrencePolicy',
  finance_events:
    'trilha só de inclusão; lida pela tela do registro, que já checa a policy dele (FinanceEntryPolicy.viewHistory e as demais)',
  // Fase 5 (ESPEC-FASE-5, A.7; trilha F0).
  image_consent_media:
    'vínculo termo↔mídia; gravado pela ImageConsentPolicy (link) e lido com a MediaAssetPolicy (view)',
  image_consent_post_takedowns:
    'registro só de inclusão da retirada de post publicado; ImageConsentPolicy (acknowledgeTakedown)',
} as const);

/**
 * Tabelas sem policy, e por quê: são infraestrutura, nunca abertas por ULID
 * nem listadas como recurso (o Laravel nem tinha model para elas).
 */
export const TABLES_WITHOUT_POLICY = Object.freeze({
  client_user: 'vínculo usuário↔cliente; quem decide é a ClientPolicy (manageTeam)',
  sessions: 'sessão de login; só o próprio fluxo de autenticação lê e grava',
  password_reset_tokens: 'token de redefinição; só o fluxo de senha lê e grava',
  notifications: 'notificação in-app; sempre consultada pelo dono (notifiable)',
  push_subscriptions: 'assinatura Web Push; sempre do próprio usuário',
  activity_log: 'auditoria imutável; a tela de auditoria autoriza pela SettingPolicy',
  report_requests:
    'pedido de geração do PDF (estado do "Gerando…"); quem decide é a ReportPolicy (create no pedido, view na lista)',
  ...WEBAPP_TABLES_WITHOUT_POLICY,
} as const);
