import { index, integer, jsonb, pgTable, text, unique } from 'drizzle-orm/pg-core';
import { bigintRef, primaryId, timestamps, timestamptz } from './_helpers';
import { clients } from './clients';

/**
 * Configurações chave/valor (agência com `client_id` nulo) e batimentos.
 * Fonte: 2026_09_14_190900_create_settings_table.php.
 */
export const settings = pgTable(
  'settings',
  {
    id: primaryId(),
    key: text('key').notNull(),
    value: jsonb('value').$type<unknown>(),
    clientId: bigintRef('client_id').references(() => clients.id, { onDelete: 'cascade' }),
    ...timestamps(),
  },
  (t) => [
    // NULLS NOT DISTINCT: só uma linha por chave da agência (client_id nulo),
    // o que no Laravel dependia do updateOrCreate. Permite upsert com ON CONFLICT.
    unique('settings_key_client_id_unique').on(t.key, t.clientId).nullsNotDistinct(),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('settings_client_id_index').on(t.clientId),
  ],
);

/**
 * Batimentos (worker, agendadores) e demais sinais de saúde (Seção 8.3).
 * Sem isto um worker parado passa dias despercebido.
 */
export const systemHeartbeats = pgTable('system_heartbeats', {
  id: primaryId(),
  name: text('name').notNull().unique(),
  lastRunAt: timestamptz('last_run_at'),
  lastDurationMs: integer('last_duration_ms'),
  /** 'ok' ou o código do problema (texto livre, como no Laravel). */
  lastStatus: text('last_status').notNull().default('ok'),
  lastMessage: text('last_message'),
  ...timestamps(),
});
