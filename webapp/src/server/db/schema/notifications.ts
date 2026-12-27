import { index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bigintRef, primaryId, timestamps, timestamptz } from './_helpers';
import type { MorphType } from './morph';
import { sessions, users } from './users';

/**
 * Notificações in-app na forma da tabela `notifications` do Laravel
 * (2026_09_19_154600_create_notifications_table.php): id uuid, `type`,
 * morph `notifiable`, `data` (JSON; no Laravel um texto com JSON) e `read_at`.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Tipo da notificação (no Laravel, a classe PHP). */
    type: text('type').notNull(),
    notifiableType: text('notifiable_type').$type<MorphType>().notNull(),
    notifiableId: bigintRef('notifiable_id').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    readAt: timestamptz('read_at'),
    ...timestamps(),
  },
  (t) => [
    index('notifications_notifiable_type_notifiable_id_index').on(t.notifiableType, t.notifiableId),
  ],
);

/**
 * Assinatura de Web Push (VAPID) de um navegador/dispositivo do usuário (PWA).
 * Presa à sessão em que foi ativada (`session_id`, cascade): sair, redefinir
 * a senha (que encerra todas as sessões), a sessão vencida apagada na
 * validação ou outra pessoa entrando no mesmo navegador levam a inscrição
 * junto — o aparelho só recebe avisos enquanto está conectado à conta
 * (docs/ARQUITETURA.md, seção 23).
 */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: primaryId(),
    userId: bigintRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sessionId: bigintRef('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    /** Chaves públicas da assinatura (`keys.p256dh` e `keys.auth`). */
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    userAgent: text('user_agent'),
    /** `expirationTime` informado pelo navegador, quando houver. */
    expiresAt: timestamptz('expires_at'),
    lastUsedAt: timestamptz('last_used_at'),
    ...timestamps(),
  },
  (t) => [
    index('push_subscriptions_user_id_index').on(t.userId),
    index('push_subscriptions_session_id_index').on(t.sessionId),
  ],
);

/**
 * Tipos de notificação gravados em `notifications.type`: o nome da classe do
 * Laravel sem o namespace (`App\Notifications\PostAwaitingApproval` →
 * `PostAwaitingApproval`). O importador converte com
 * `LARAVEL_NOTIFICATION_CLASSES`. Os tipos das áreas que só o webapp tem (galerias na Fase 2,
 * comercial na Fase 3) vêm depois e ficam fora do mapa do importador
 * (`LARAVEL_NOTIFICATION_TYPES`).
 */
export const NotificationType = Object.freeze({
  PostAwaitingApproval: 'PostAwaitingApproval',
  ApprovalDeadlineApproaching: 'ApprovalDeadlineApproaching',
  ApprovalDecided: 'ApprovalDecided',
  PostPublished: 'PostPublished',
  PostPublishFailed: 'PostPublishFailed',
  PostRescheduledByQuota: 'PostRescheduledByQuota',
  SocialAccountExpired: 'SocialAccountExpired',
  CloudConnectionExpired: 'CloudConnectionExpired',
  MonthlyReportReady: 'MonthlyReportReady',
  SystemAlert: 'SystemAlert',
  // `UserInvited` não grava em `notifications` (só e-mail, para endereço avulso, APROVACAO-149).
  // Só do webapp (ESPEC-FASES-2-4, F.3.3): `data` sempre com `client_ulid` e `gallery_ulid`.
  GallerySelectionSubmitted: 'GallerySelectionSubmitted',
  GalleryDeadlinePassed: 'GalleryDeadlinePassed',
  // Só do webapp (ESPEC-FASES-2-4, G.3.4): `data` com `client_ulid` (orçamento ou contrato de
  // cliente) e/ou `lead_ulid` (orçamento de contato), que a exclusão LGPD usa para apagar.
  QuoteAccepted: 'QuoteAccepted',
  QuoteDeclined: 'QuoteDeclined',
  QuoteChangeRequested: 'QuoteChangeRequested',
  QuoteRenewalRequested: 'QuoteRenewalRequested',
  QuoteExpired: 'QuoteExpired',
  LeadConversionNeeded: 'LeadConversionNeeded',
  ContractSignatureNeeded: 'ContractSignatureNeeded',
  ContractSigned: 'ContractSigned',
  ContractSignerDeclined: 'ContractSignerDeclined',
  // Só do webapp (ESPEC-FASES-2-4, H.3.3): `data` com `client_ulid` quando falam de cliente (o
  // "Já paguei" e os avisos do fee; a troca da chave Pix não fala de cliente).
  FinancePayerNotified: 'FinancePayerNotified',
  FinanceRecurrenceAlert: 'FinanceRecurrenceAlert',
  FinancePixKeyChanged: 'FinancePixKeyChanged',
  // Só do webapp (ESPEC-FASE-5, A.5; trilha F0): os 10 avisos da Fase 5, todos com `client_ulid` no
  // `data` quando falam de um cliente (a exclusão LGPD apaga por ele). Nunca nome de paciente
  // (CFM-D11): nas autorizações de imagem, só `consent_ulid` e contagens.
  GalleryPurgeScheduled: 'GalleryPurgeScheduled',
  GalleryExtrasPaid: 'GalleryExtrasPaid',
  ImageConsentRevoked: 'ImageConsentRevoked',
  ImageConsentExpiring: 'ImageConsentExpiring',
  ImageConsentExpired: 'ImageConsentExpired',
  ContentPlanAwaiting: 'ContentPlanAwaiting',
  ContentPlanDecided: 'ContentPlanDecided',
  MaterialRequested: 'MaterialRequested',
  MaterialItemMarked: 'MaterialItemMarked',
  MaterialRequestReady: 'MaterialRequestReady',
} as const);
export type NotificationType = (typeof NotificationType)[keyof typeof NotificationType];

/**
 * Os tipos que existem como classe em `../app/Notifications` (ESPEC-FASES-2-4, C-8): só estes
 * entram no mapa do importador. Um tipo novo do webapp acrescentado acima não vira classe PHP
 * inexistente.
 */
export const LARAVEL_NOTIFICATION_TYPES = Object.freeze([
  NotificationType.PostAwaitingApproval,
  NotificationType.ApprovalDeadlineApproaching,
  NotificationType.ApprovalDecided,
  NotificationType.PostPublished,
  NotificationType.PostPublishFailed,
  NotificationType.PostRescheduledByQuota,
  NotificationType.SocialAccountExpired,
  NotificationType.CloudConnectionExpired,
  NotificationType.MonthlyReportReady,
  NotificationType.SystemAlert,
] as const satisfies readonly NotificationType[]);

export const LARAVEL_NOTIFICATION_CLASSES: Readonly<Record<string, NotificationType>> =
  Object.freeze(
    Object.fromEntries(
      LARAVEL_NOTIFICATION_TYPES.map((type) => [`App\\Notifications\\${type}`, type]),
    ),
  );
