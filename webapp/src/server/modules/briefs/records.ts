import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { briefs, clients } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { BRIEF_MESSAGES } from '@/shared/rules/briefs';

export type BriefRow = typeof briefs.$inferSelect;

/**
 * Briefing por ULID, **sem** escopo de tenant (quem chama autoriza pela
 * policy: 403 para briefing de cliente alheio) e sem os excluídos: ULID
 * malformado, inexistente ou excluído → 404. `clientActive` diz se o cliente
 * ainda não foi arquivado.
 */
export async function findBriefByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: { forUpdate?: boolean } = {},
): Promise<{ brief: BriefRow; clientActive: boolean }> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(BRIEF_MESSAGES.briefNotFound);
  }
  const query = db
    .select({ brief: briefs, clientId: clients.id })
    .from(briefs)
    .leftJoin(clients, and(eq(clients.id, briefs.clientId), isNull(clients.deletedAt)))
    .where(and(eq(briefs.ulid, ulid), isNull(briefs.deletedAt)))
    .limit(1);
  const [row] = options.forUpdate ? await query.for('update', { of: briefs }) : await query;
  if (row === undefined) {
    throw new NotFoundError(BRIEF_MESSAGES.briefNotFound);
  }
  return { brief: row.brief, clientActive: row.clientId !== null };
}
