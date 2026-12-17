import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
} from 'drizzle-orm/pg-core';
import { bigintRef, enumCheck, primaryId, softDeletes, timestamps, timestamptz } from './_helpers';
import { clients } from './clients';
import { COMMENTABLE_TYPES, type CommentableType } from './morph';
import { users } from './users';

/**
 * Comentários em posts e briefings (morph `commentable`).
 * Fonte: 2026_09_14_190600_create_comments_table.php.
 * `is_internal = true` JAMAIS é exposto a usuário do tipo client.
 */
export const comments = pgTable(
  'comments',
  {
    id: primaryId(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    commentableType: text('commentable_type').$type<CommentableType>().notNull(),
    commentableId: bigintRef('commentable_id').notNull(),
    userId: bigintRef('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** Comentário vindo de link mágico não tem usuário autenticado. */
    guestName: text('guest_name'),
    guestEmail: text('guest_email'),
    body: text('body').notNull(),
    isInternal: boolean('is_internal').notNull().default(false),
    parentId: bigintRef('parent_id').references((): AnyPgColumn => comments.id, {
      onDelete: 'cascade',
    }),
    postVersion: integer('post_version'),
    resolvedAt: timestamptz('resolved_at'),
    resolvedBy: bigintRef('resolved_by').references(() => users.id, { onDelete: 'set null' }),
    attachments: jsonb('attachments').$type<unknown[]>(),
    ...timestamps(),
    ...softDeletes(),
  },
  (t) => [
    index('comments_commentable_type_commentable_id_index').on(t.commentableType, t.commentableId),
    index('comments_is_internal_index').on(t.isInternal),
    index('comments_client_id_created_at_index').on(t.clientId, t.createdAt),
    enumCheck('comments', t.commentableType, COMMENTABLE_TYPES),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('comments_parent_id_index').on(t.parentId),
    index('comments_resolved_by_index').on(t.resolvedBy),
    index('comments_user_id_index').on(t.userId),
  ],
);
