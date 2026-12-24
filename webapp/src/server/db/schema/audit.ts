import { index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bigintRef, primaryId, timestamps } from './_helpers';
import type { MorphType } from './morph';

/**
 * Log de atividade imutável, na mesma forma da tabela do spatie/activitylog
 * (2026_09_14_180444..180446): quem fez o quê, quando, em qual registro, com
 * valores antes e depois em `properties` (`attributes`/`old`). Sem chave
 * estrangeira, como no Laravel: o histórico sobrevive à exclusão do registro.
 */
export const activityLog = pgTable(
  'activity_log',
  {
    id: primaryId(),
    /** Nome curto do model auditado ('Post', 'Client'...), como no Laravel. */
    logName: text('log_name'),
    description: text('description').notNull(),
    subjectType: text('subject_type').$type<MorphType>(),
    subjectId: bigintRef('subject_id'),
    /** created | updated | deleted */
    event: text('event'),
    causerType: text('causer_type').$type<MorphType>(),
    causerId: bigintRef('causer_id'),
    properties: jsonb('properties').$type<Record<string, unknown>>(),
    batchUuid: uuid('batch_uuid'),
    ...timestamps(),
  },
  (t) => [
    index('activity_log_log_name_index').on(t.logName),
    index('activity_log_subject_index').on(t.subjectType, t.subjectId),
    index('activity_log_causer_index').on(t.causerType, t.causerId),
    // Retenção (limpar-logs apaga auditoria com mais de 365 dias).
    index('activity_log_created_at_index').on(t.createdAt),
  ],
);
