import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import {
  agencyManagesFinanceEntry,
  agencySeesFinanceEntry,
} from '@/server/authz/policies/finance-entry';
import { FORBIDDEN_MESSAGE } from '@/server/authz/policy';
import type { DbOrTx } from '@/server/db/client';
import { clients, users } from '@/server/db/schema';
import { ConflictError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { agencyToday } from '@/shared/rules/agency-time';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { entryRecordOf, type FinanceEntryRow } from './records';

/**
 * Peças comuns dos casos de uso do financeiro (passo F4-3): as checagens de quem vê e de quem mexe
 * no título (na ordem: vê → 403; está anonimizado → 409; mexe → 403), o "hoje" da agência no
 * relógio do banco, o cliente ativo e a tradução da violação de índice único.
 */

/** O código do erro (SQLSTATE) e a constraint, descendo pelos `cause` do drizzle. */
function pgErrorOf(error: unknown): { code?: string; constraint?: string } | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    const { code, constraint } = current as { code?: unknown; constraint?: unknown };
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return { code, constraint: typeof constraint === 'string' ? constraint : undefined };
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/** Violação de índice único (23505), opcionalmente de uma constraint específica. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const pg = pgErrorOf(error);
  return (
    pg !== null && pg.code === '23505' && (constraint === undefined || pg.constraint === constraint)
  );
}

/** "Hoje" da agência (Recife) no relógio do banco. */
export async function financeToday(db: DbOrTx): Promise<string> {
  return agencyToday(await dbClock(db));
}

/** A agência vê o título (o portal não usa estes casos de uso)? Senão, 403 com o texto padrão. */
export function assertSeesEntry(ctx: RequestContext, entry: FinanceEntryRow): void {
  if (!agencySeesFinanceEntry(ctx, entryRecordOf(entry))) {
    throw new ForbiddenError(FORBIDDEN_MESSAGE, { details: { action: 'view' } });
  }
}

/**
 * A agência mexe no título (`finance.manage` no cliente alcançado)? Na ordem: vê (403) → o título
 * anonimizado pela LGPD não muda mais (409) → tem `finance.manage` (403).
 */
export function assertManagesEntry(ctx: RequestContext, entry: FinanceEntryRow): void {
  assertSeesEntry(ctx, entry);
  if (entry.anonymizedAt !== null) {
    throw new ConflictError(FINANCE_CORE_MESSAGES.entryAnonymized);
  }
  if (!agencyManagesFinanceEntry(ctx, entryRecordOf(entry))) {
    throw new ForbiddenError(FORBIDDEN_MESSAGE, { details: { action: 'manage' } });
  }
}

/** O cliente existe e não está arquivado (lançamento novo). Arquivado → 422 no campo. */
export async function assertClientActive(
  db: DbOrTx,
  clientId: number,
  field = 'clientUlid',
): Promise<{ id: number; ulid: string; name: string }> {
  const [client] = await db
    .select({ id: clients.id, ulid: clients.ulid, name: clients.name })
    .from(clients)
    .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)))
    .limit(1);
  if (client === undefined) {
    throw ValidationError.field(field, FINANCE_CORE_MESSAGES.clientArchived);
  }
  return client;
}

/** O ULID do cliente (para o histórico e os e-mails), ou `null`. */
export async function clientUlidOf(db: DbOrTx, clientId: number | null): Promise<string | null> {
  if (clientId === null) {
    return null;
  }
  const [client] = await db
    .select({ ulid: clients.ulid })
    .from(clients)
    .where(eq(clients.id, clientId))
    .limit(1);
  return client?.ulid ?? null;
}

/** O nome de quem agiu (para "cancelado por Ana"), ou "a equipe". */
export async function userNameOf(db: DbOrTx, userId: number | null): Promise<string> {
  if (userId === null) {
    return FINANCE_CORE_MESSAGES.someoneFromTeam;
  }
  const [user] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return user?.name ?? FINANCE_CORE_MESSAGES.someoneFromTeam;
}

/** O ULID de uma linha por id (conta, categoria) para o histórico. */
export function nullableUlid<T extends { ulid: string }>(row: T | null | undefined): string | null {
  return row?.ulid ?? null;
}
