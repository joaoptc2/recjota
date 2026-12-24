import { boolean, index, jsonb, pgTable, smallint, text } from 'drizzle-orm/pg-core';
import { PublishStage } from '../../../shared/enums/publish-stage';
import { bigintRef, createdAtOnly, enumCheck, primaryId } from './_helpers';
import { posts } from './posts';

/**
 * Registro imutável de cada chamada do motor de publicação (Seção 8).
 * request/response nunca guardam token inteiro: o logger mascara antes.
 * Fonte: 2026_09_21_130000_create_publish_logs_and_container_tracking.php.
 */
export const publishLogs = pgTable(
  'publish_logs',
  {
    id: primaryId(),
    postId: bigintRef('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    attempt: smallint('attempt').notNull().default(1),
    stage: text('stage', { enum: PublishStage.values }).notNull(),
    request: jsonb('request').$type<Record<string, unknown>>(),
    response: jsonb('response').$type<Record<string, unknown>>(),
    succeeded: boolean('succeeded').notNull().default(false),
    error: text('error'),
    ...createdAtOnly(),
  },
  (t) => [
    index('publish_logs_post_id_created_at_index').on(t.postId, t.createdAt),
    index('publish_logs_created_idx').on(t.createdAt),
    enumCheck('publish_logs', t.stage, PublishStage.values),
  ],
);
