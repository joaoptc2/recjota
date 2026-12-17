import 'server-only';
import type { BasicPolicy } from '../policy';
import { approvalPolicy } from './approval';
import { approvalLinkPolicy } from './approval-link';
import { briefPolicy } from './brief';
import { calendarEventPolicy } from './calendar-event';
import { campaignPolicy } from './campaign';
import { clientPolicy } from './client';
import { clientSettingPolicy } from './client-setting';
import { cloudConnectionPolicy } from './cloud-connection';
import { commentPolicy } from './comment';
import { hashtagSetPolicy } from './hashtag-set';
import { invitationPolicy } from './invitation';
import { mediaAssetPolicy } from './media-asset';
import { mediaFolderPolicy } from './media-folder';
import { metricAccountDailyPolicy } from './metric-account-daily';
import { metricPostPolicy } from './metric-post';
import { postPolicy } from './post';
import { postMediaPolicy } from './post-media';
import { postVersionPolicy } from './post-version';
import { publishLogPolicy } from './publish-log';
import { publishingQuotaPolicy } from './publishing-quota';
import { reportPolicy } from './report';
import { settingPolicy } from './setting';
import { socialAccountPolicy } from './social-account';
import { systemHeartbeatPolicy } from './system-heartbeat';
import { taskPolicy } from './task';
import { userPolicy } from './user';

export type * from './records';
/**
 * Uma policy por model do Laravel (as 26 de ../app/Policies), todas com
 * viewAny/view/create/update/delete e as ações extras de lá. Uso:
 *
 *   assertCan(ctx, postPolicy, 'update', post);          // lança ForbiddenError
 *   if (can(ctx, commentPolicy, 'createInternal')) ...
 */
export {
  approvalLinkPolicy,
  approvalPolicy,
  briefPolicy,
  calendarEventPolicy,
  campaignPolicy,
  clientPolicy,
  clientSettingPolicy,
  cloudConnectionPolicy,
  commentPolicy,
  hashtagSetPolicy,
  invitationPolicy,
  mediaAssetPolicy,
  mediaFolderPolicy,
  metricAccountDailyPolicy,
  metricPostPolicy,
  postMediaPolicy,
  postPolicy,
  postVersionPolicy,
  publishingQuotaPolicy,
  publishLogPolicy,
  reportPolicy,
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
} as const);
