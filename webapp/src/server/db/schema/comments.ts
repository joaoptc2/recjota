import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import {
  bigintRef,
  enumCheck,
  nullableUlidColumn,
  primaryId,
  softDeletes,
  timestamps,
  timestamptz,
} from './_helpers';
import { clients } from './clients';
import { mediaAssets } from './media';
import { COMMENTABLE_TYPES, type CommentableType } from './morph';
import { users } from './users';

/**
 * Comentários em posts, briefings e (só no webapp) temas da pauta (morph `commentable`).
 * Fonte: 2026_09_14_190600_create_comments_table.php.
 * `is_internal = true` JAMAIS é exposto a usuário do tipo client.
 *
 * Revisão de vídeo (ESPEC-FASE-5, frente V; migration 0019): `ulid` (chave pública para "Marcar como
 * feito"), `media_asset_id` e `timecode_ms` (comentário num momento do vídeo). Sem CHECK que amarre
 * tempo e mídia (o `set null` da mídia o violaria): o caso de uso garante o par.
 */
export const comments = pgTable(
  'comments',
  {
    id: primaryId(),
    /** Nulo só em linha antiga (antes da 0019); o importador deriva de `created_at`. */
    ulid: nullableUlidColumn(),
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
    /** Mídia do post comentada (vídeo ou foto do carrossel). Não segura o apagamento da mídia. */
    mediaAssetId: bigintRef('media_asset_id').references((): AnyPgColumn => mediaAssets.id, {
      onDelete: 'set null',
    }),
    /** Momento do vídeo em milissegundos, até 3 h. */
    timecodeMs: integer('timecode_ms'),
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
    uniqueIndex('comments_ulid_unique').on(t.ulid).where(sql`${t.ulid} is not null`),
    index('comments_media_asset_id_index').on(t.mediaAssetId),
    check(
      'comments_timecode_check',
      sql`${t.timecodeMs} is null or ${t.timecodeMs} between 0 and 10800000`,
    ),
  ],
);
