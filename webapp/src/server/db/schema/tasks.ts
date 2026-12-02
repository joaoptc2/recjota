import { index, jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { TaskPriority } from '../../../shared/enums/task-priority';
import { TaskStatus } from '../../../shared/enums/task-status';
import {
  bigintRef,
  enumCheck,
  primaryId,
  softDeletes,
  timestamps,
  timestamptz,
  ulidColumn,
} from './_helpers';
import { campaigns } from './campaigns';
import { clients } from './clients';
import { posts } from './posts';
import { users } from './users';

/** Fonte: 2026_09_14_190700_create_operations_tables.php (tasks). */
export const tasks = pgTable(
  'tasks',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    assigneeId: bigintRef('assignee_id').references(() => users.id, { onDelete: 'set null' }),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    dueAt: timestamptz('due_at'),
    priority: text('priority', { enum: TaskPriority.values })
      .notNull()
      .default(TaskPriority.Normal),
    status: text('status', { enum: TaskStatus.values }).notNull().default(TaskStatus.Todo),
    checklist: jsonb('checklist').$type<unknown[]>(),
    relatedPostId: bigintRef('related_post_id').references(() => posts.id, {
      onDelete: 'set null',
    }),
    relatedCampaignId: bigintRef('related_campaign_id').references(() => campaigns.id, {
      onDelete: 'set null',
    }),
    completedAt: timestamptz('completed_at'),
    ...timestamps(),
    ...softDeletes(),
  },
  (t) => [
    index('tasks_status_index').on(t.status),
    index('tasks_client_id_status_index').on(t.clientId, t.status),
    index('tasks_assignee_id_due_at_index').on(t.assigneeId, t.dueAt),
    enumCheck('tasks', t.priority, TaskPriority.values),
    enumCheck('tasks', t.status, TaskStatus.values),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('tasks_created_by_index').on(t.createdBy),
    index('tasks_related_campaign_id_index').on(t.relatedCampaignId),
    index('tasks_related_post_id_index').on(t.relatedPostId),
  ],
);
