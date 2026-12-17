import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { clients, tasks } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { TASK_MESSAGES } from '@/shared/rules/tasks';

export type TaskRow = typeof tasks.$inferSelect;

/**
 * Tarefa por ULID, **sem** escopo de tenant (quem chama autoriza pela
 * policy, que responde 403 para tarefa de cliente alheio) e sem as excluídas
 * (soft delete): ULID malformado, inexistente ou excluída → 404. No Laravel
 * o `move` recebia id inteiro e buscava com escopo (404 para cliente alheio,
 * POSTS-162).
 */
export async function findTaskByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: { forUpdate?: boolean } = {},
): Promise<TaskRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(TASK_MESSAGES.taskNotFound);
  }
  const query = db
    .select()
    .from(tasks)
    .where(and(eq(tasks.ulid, ulid), isNull(tasks.deletedAt)))
    .limit(1);
  const [task] = options.forUpdate ? await query.for('update') : await query;
  if (task === undefined) {
    throw new NotFoundError(TASK_MESSAGES.taskNotFound);
  }
  return task;
}

/**
 * O cliente da tarefa ainda está ativo no sistema (não arquivado)? O quadro
 * não mostra tarefas de cliente arquivado, então o ULID enviado à mão também
 * não as move (404, também para quem vê todos os clientes).
 */
export async function assertTaskClientActive(task: TaskRow, db: DbOrTx): Promise<void> {
  const [client] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, task.clientId), isNull(clients.deletedAt)))
    .limit(1);
  if (client === undefined) {
    throw new NotFoundError(TASK_MESSAGES.clientArchived);
  }
}
