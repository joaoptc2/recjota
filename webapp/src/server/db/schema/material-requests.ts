import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  pgTable,
  smallint,
  text,
} from 'drizzle-orm/pg-core';
import { MaterialItemKind } from '../../../shared/enums/material-item-kind';
import { MaterialItemStatus } from '../../../shared/enums/material-item-status';
import { MaterialRequestStatus } from '../../../shared/enums/material-request-status';
import { bigintRef, enumCheck, primaryId, timestamps, timestamptz, ulidColumn } from './_helpers';
import { clients } from './clients';
import { contentIdeas } from './content-plan';
import { mediaFolders } from './media';
import { users } from './users';

/**
 * Pedido de material ao cliente, com checklist (ESPEC-FASE-5, frente A, A-D19 a A-D26; migration
 * 0018). Só do webapp. O cliente envia pelo portal só pelo item (`?pedido=`); os arquivos caem na
 * pasta do pedido ("Pedidos de material/{título}") e ficam na biblioteca mesmo se o pedido sumir
 * (`media_assets.material_request_item_id` é `set null`). Os casos de uso são da trilha A2.
 *
 * Mesmo cliente (revisão adversarial, FA.3): `content_idea_id` e `folder_id` são resolvidos por ULID
 * e filtrados pelo `client_id` do pedido no caso de uso (sem gatilho).
 */
export const materialRequests = pgTable(
  'material_requests',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    /** 1 a 120 caracteres (Zod). */
    title: text('title').notNull(),
    /** Até 2.000 caracteres (Zod). */
    message: text('message'),
    /** Prazo, `AAAA-MM-DD` (fuso do cliente). */
    dueOn: text('due_on'),
    status: text('status', { enum: MaterialRequestStatus.values })
      .notNull()
      .default(MaterialRequestStatus.Draft),
    contentIdeaId: bigintRef('content_idea_id').references((): AnyPgColumn => contentIdeas.id, {
      onDelete: 'set null',
    }),
    folderId: bigintRef('folder_id').references((): AnyPgColumn => mediaFolders.id, {
      onDelete: 'set null',
    }),
    /** Lembretes do prazo: 1 = 2 dias antes, 2 = no dia, 3 = 2 dias depois (`dueReminderStage`). */
    reminderStage: smallint('reminder_stage').notNull().default(0),
    sentAt: timestamptz('sent_at'),
    completedAt: timestamptz('completed_at'),
    canceledAt: timestamptz('canceled_at'),
    sentBy: bigintRef('sent_by').references(() => users.id, { onDelete: 'set null' }),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    index('material_requests_client_id_status_index').on(t.clientId, t.status),
    index('material_requests_status_due_on_index').on(t.status, t.dueOn),
    index('material_requests_content_idea_id_index').on(t.contentIdeaId),
    index('material_requests_folder_id_index').on(t.folderId),
    index('material_requests_sent_by_index').on(t.sentBy),
    index('material_requests_created_by_index').on(t.createdBy),
    enumCheck('material_requests', t.status, MaterialRequestStatus.values),
    check(
      'material_requests_due_on_format_check',
      sql`${t.dueOn} is null or ${t.dueOn} ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'`,
    ),
    check(
      'material_requests_status_coherence_check',
      sql`(${t.status} <> 'open' or ${t.sentAt} is not null) and (${t.status} <> 'completed' or ${t.completedAt} is not null) and (${t.status} <> 'canceled' or ${t.canceledAt} is not null)`,
    ),
  ],
);

/**
 * Item do checklist do pedido. `client_id` copiado do pedido (tenancy e LGPD). Até 30 itens por
 * pedido e 30 arquivos por item (Zod e caso de uso).
 */
export const materialRequestItems = pgTable(
  'material_request_items',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    requestId: bigintRef('request_id')
      .notNull()
      .references(() => materialRequests.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull().default(0),
    /** 1 a 120 caracteres (Zod). */
    label: text('label').notNull(),
    /** Até 500 caracteres (Zod). */
    hint: text('hint'),
    kind: text('kind', { enum: MaterialItemKind.values }).notNull(),
    required: boolean('required').notNull().default(true),
    status: text('status', { enum: MaterialItemStatus.values })
      .notNull()
      .default(MaterialItemStatus.Pending),
    /** Resposta escrita (só item de texto), até 4.000 caracteres (Zod). */
    responseText: text('response_text'),
    /** "Não tenho isso" e recados, até 500 caracteres (Zod). */
    clientNote: text('client_note'),
    agencyNote: text('agency_note'),
    markedBy: bigintRef('marked_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedBy: bigintRef('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    markedAt: timestamptz('marked_at'),
    reviewedAt: timestamptz('reviewed_at'),
    ...timestamps(),
  },
  (t) => [
    index('material_request_items_request_id_position_index').on(t.requestId, t.position),
    index('material_request_items_client_id_index').on(t.clientId),
    index('material_request_items_marked_by_index').on(t.markedBy),
    index('material_request_items_reviewed_by_index').on(t.reviewedBy),
    enumCheck('material_request_items', t.kind, MaterialItemKind.values),
    enumCheck('material_request_items', t.status, MaterialItemStatus.values),
    check(
      'material_request_items_text_check',
      sql`${t.responseText} is null or ${t.kind} = 'text'`,
    ),
  ],
);
