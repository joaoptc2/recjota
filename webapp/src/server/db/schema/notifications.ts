import { index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bigintRef, primaryId, timestamps, timestamptz } from './_helpers';
import type { MorphType } from './morph';
import { users } from './users';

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

/** Assinatura de Web Push (VAPID) de um navegador/dispositivo do usuário (PWA). */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: primaryId(),
    userId: bigintRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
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
  (t) => [index('push_subscriptions_user_id_index').on(t.userId)],
);

/**
 * Tipos de notificação gravados em `notifications.type`: o nome da classe do
 * Laravel sem o namespace (`App\Notifications\PostAwaitingApproval` →
 * `PostAwaitingApproval`). O importador converte com
 * `LARAVEL_NOTIFICATION_CLASSES`.
 */
export const NotificationType = Object.freeze({
  PostAwaitingApproval: 'PostAwaitingApproval',
  ApprovalDeadlineApproaching: 'ApprovalDeadlineApproaching',
  ApprovalDecided: 'ApprovalDecided',
} as const);
export type NotificationType = (typeof NotificationType)[keyof typeof NotificationType];

export const LARAVEL_NOTIFICATION_CLASSES: Readonly<Record<string, NotificationType>> =
  Object.freeze(
    Object.fromEntries(
      Object.values(NotificationType).map((type) => [`App\\Notifications\\${type}`, type]),
    ),
  );
