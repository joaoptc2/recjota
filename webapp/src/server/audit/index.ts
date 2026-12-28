import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { type DbOrTx, getDb } from '@/server/db/client';
import { activityLog, MorphType } from '@/server/db/schema';
import { isSensitiveKey } from '@/server/lib/logger';

/**
 * Auditoria (equivalente ao spatie/activitylog com o trait `Auditable` do
 * Laravel): cada mudança em entidade auditável vira uma linha imutável em
 * `activity_log` com quem fez, o quê, em qual registro e os valores antes e
 * depois — **só das colunas auditáveis** e só das que mudaram. Mudança sem
 * coluna auditável não grava nada (`dontSubmitEmptyLogs`). Senhas e tokens
 * nunca entram (além de fora das listas, toda chave sensível é descartada).
 *
 * Forma das `properties` (igual à do spatie, para a importação):
 * - created → `{ attributes: {...} }`
 * - restored → `{ attributes: {...} }` (todas as colunas auditáveis, como o created; só a
 *   reconexão de conta do Instagram desconectada restaura, CLIENTES-068)
 * - updated → `{ attributes: {mudou: novo}, old: {mudou: antigo} }`
 * - deleted → `{ old: {...} }`
 */

/** Colunas auditadas por model (`$auditable` de ../app/Models). */
export const AUDITABLE_ATTRIBUTES = Object.freeze({
  User: ['name', 'email', 'type', 'is_active', 'timezone', 'locale'],
  Client: ['name', 'legal_name', 'document', 'status', 'timezone', 'notes', 'brand_colors'],
  ClientSetting: [
    'approval_required',
    'internal_review_required',
    'approval_deadline_hours',
    'auto_publish_on_approval',
    'min_approvals',
  ],
  CloudConnection: [
    'provider',
    'account_email',
    'account_name',
    'status',
    'token_expires_at',
    'root_folder_id',
  ],
  Post: [
    'caption',
    'first_comment',
    'scheduled_at',
    'status',
    'approval_status',
    'social_account_id',
    'campaign_id',
    'type',
    'current_version',
    'approved_version',
  ],
  SocialAccount: [
    'username',
    'display_name',
    'account_type',
    'connection_status',
    'token_expires_at',
    'scopes',
  ],
} as const);

export type AuditableModel = keyof typeof AUDITABLE_ATTRIBUTES;

/** Apelido polimórfico gravado em `subject_type` para cada model auditável. */
export const AUDITABLE_MORPH: Readonly<Record<AuditableModel, MorphType>> = Object.freeze({
  User: MorphType.User,
  Client: MorphType.Client,
  ClientSetting: MorphType.ClientSetting,
  CloudConnection: MorphType.CloudConnection,
  Post: MorphType.Post,
  SocialAccount: MorphType.SocialAccount,
});

export type AuditEvent = 'created' | 'restored' | 'updated' | 'deleted';

export type AuditRow = Record<string, unknown>;
type Row = AuditRow;

function snakeToCamel(column: string): string {
  return column.replace(/_([a-z0-9])/g, (_, char: string) => char.toUpperCase());
}

function serialize(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value === undefined) {
    return null;
  }
  return value;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(serialize(a)) === JSON.stringify(serialize(b));
}

/** Lê a coluna (snake_case) de uma linha do Drizzle (camelCase) ou de um objeto snake_case. */
function read(row: Row, column: string): unknown {
  const camel = snakeToCamel(column);
  if (Object.hasOwn(row, camel)) {
    return row[camel];
  }
  return row[column];
}

function has(row: Row, column: string): boolean {
  return Object.hasOwn(row, snakeToCamel(column)) || Object.hasOwn(row, column);
}

function safeColumns(columns: readonly string[]): readonly string[] {
  return columns.filter((column) => !isSensitiveKey(column));
}

function valuesOf(columns: readonly string[], row: Row): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const column of safeColumns(columns)) {
    if (has(row, column)) {
      values[column] = serialize(read(row, column));
    }
  }
  return values;
}

/** Valores auditáveis de uma linha (só as colunas presentes). */
export function auditableValues(model: AuditableModel, row: Row): Record<string, unknown> {
  return valuesOf(AUDITABLE_ATTRIBUTES[model], row);
}

/**
 * `properties` do registro de auditoria, ou `null` quando não há o que
 * gravar (nenhuma coluna auditável mudou).
 */
export function auditProperties(
  model: AuditableModel,
  event: AuditEvent,
  before: Row | null,
  after: Row | null,
): Record<string, unknown> | null {
  return auditPropertiesForColumns(AUDITABLE_ATTRIBUTES[model], event, before, after);
}

/**
 * O mesmo cálculo de `auditProperties` para uma lista de colunas qualquer: a auditoria das
 * entidades que só o webapp tem (`src/server/audit/webapp.ts`) usa a lista dela, sem mexer em
 * `AUDITABLE_ATTRIBUTES` (que é o `$auditable` do Laravel).
 */
export function auditPropertiesForColumns(
  columns: readonly string[],
  event: AuditEvent,
  before: Row | null,
  after: Row | null,
): Record<string, unknown> | null {
  if (event === 'created' || event === 'restored') {
    const attributes = valuesOf(columns, after ?? {});
    return Object.keys(attributes).length === 0 ? null : { attributes };
  }
  if (event === 'deleted') {
    const old = valuesOf(columns, before ?? {});
    return Object.keys(old).length === 0 ? null : { old };
  }
  const attributes: Record<string, unknown> = {};
  const old: Record<string, unknown> = {};
  for (const column of safeColumns(columns)) {
    if (!after || !has(after, column)) {
      continue;
    }
    const next = read(after, column);
    const previous = before ? read(before, column) : undefined;
    if (!sameValue(previous, next)) {
      attributes[column] = serialize(next);
      old[column] = serialize(previous);
    }
  }
  return Object.keys(attributes).length === 0 ? null : { attributes, old };
}

export interface ActivityEntry {
  logName?: string | null;
  description: string;
  event?: string | null;
  subject?: { type: MorphType; id: number } | null;
  /** Usuário que causou (nulo = sistema, visitante ou o próprio cadastro). */
  causerId?: number | null;
  properties?: Record<string, unknown> | null;
}

function sanitizeProperties(value: unknown, depth = 0): unknown {
  if (depth > 10 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeProperties(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!isSensitiveKey(key)) {
      out[key] = sanitizeProperties(item, depth + 1);
    }
  }
  return out;
}

/** Grava uma linha de atividade (texto livre: ex. "Convite cancelado"). */
export async function recordActivity(entry: ActivityEntry, db: DbOrTx = getDb()): Promise<void> {
  await db.insert(activityLog).values({
    logName: entry.logName ?? null,
    description: entry.description,
    event: entry.event ?? null,
    subjectType: entry.subject?.type ?? null,
    subjectId: entry.subject?.id ?? null,
    causerType: entry.causerId ? MorphType.User : null,
    causerId: entry.causerId ?? null,
    properties: (sanitizeProperties(entry.properties ?? {}) as Record<string, unknown>) ?? {},
  });
}

export interface ModelChange {
  model: AuditableModel;
  event: AuditEvent;
  subjectId: number;
  before?: Row | null;
  after?: Row | null;
  /** Quem agiu: contexto (usa o usuário dele) ou id; nulo/sistema = sem causador. */
  causer?: RequestContext | number | null;
}

/** Id de quem causou: contexto (usa o usuário dele), id, ou nulo (sistema, visitante). */
export function causerIdOf(causer: ModelChange['causer']): number | null {
  if (causer === null || causer === undefined) {
    return null;
  }
  if (typeof causer === 'number') {
    return causer;
  }
  return causer.user?.id ?? null;
}

/**
 * Audita a mudança de uma entidade auditável (created/restored/updated/deleted).
 * Devolve `false` quando nada foi gravado (nenhuma coluna auditável mudou).
 */
export async function auditModelChange(
  change: ModelChange,
  db: DbOrTx = getDb(),
): Promise<boolean> {
  const properties = auditProperties(
    change.model,
    change.event,
    change.before ?? null,
    change.after ?? null,
  );
  if (properties === null) {
    return false;
  }
  await recordActivity(
    {
      logName: change.model,
      description: change.event,
      event: change.event,
      subject: { type: AUDITABLE_MORPH[change.model], id: change.subjectId },
      causerId: causerIdOf(change.causer),
      properties,
    },
    db,
  );
  return true;
}
