import 'server-only';
import { eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { taskPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { tasks } from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { completedAtFor, TASK_MESSAGES } from '@/shared/rules/tasks';
import { moveTaskSchema } from '@/shared/schemas/tasks';
import { assertTaskClientActive, findTaskByUlid, type TaskRow } from '../records';

export interface MoveTaskResult {
  task: TaskRow;
  /** A tarefa já estava na coluna de destino (nada foi gravado). */
  unchanged: boolean;
}

/**
 * Mover a tarefa no quadro, arrastando ou pelo menu "Mover" (`TaskBoard::move`
 * + `MoveTask`, POSTS-105, POSTS-108): de qualquer coluna para qualquer
 * coluna, sem restrição de transição; entrar em "Concluída" mantém o
 * `completed_at` que havia ou grava agora, e qualquer outra coluna o limpa.
 *
 * Diferenças do Laravel: a tarefa chega por ULID e é carregada **sem** escopo
 * e travada — cliente alheio ou papel sem `tasks.manage` → 403 pela policy
 * (no Laravel, id inteiro e 404 pelo escopo, POSTS-162); inexistente,
 * malformada ou excluída → 404; tarefa de cliente arquivado → 404 (o quadro
 * não a mostra); coluna fora do enum → mensagem (no Laravel, `ValueError`,
 * POSTS-318). Mover para a coluna em que já está não grava nada (no Laravel
 * salvava sem mudar `completed_at`, POSTS-252).
 */
export async function moveTask(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<MoveTaskResult> {
  const parsed = moveTaskSchema.safeParse(input);
  if (!parsed.success) {
    throw ValidationError.fromIssues(
      parsed.error.issues,
      parsed.error.issues[0]?.message ?? TASK_MESSAGES.status,
    );
  }
  const { taskUlid, status } = parsed.data;
  return withTransaction(async (tx) => {
    const before = await findTaskByUlid(taskUlid, tx, { forUpdate: true });
    assertCan(ctx, taskPolicy, 'update', before);
    await assertTaskClientActive(before, tx);
    if (before.status === status) {
      return { task: before, unchanged: true };
    }
    const [task] = await tx
      .update(tasks)
      .set({ status, completedAt: completedAtFor(status, before.completedAt, now) })
      .where(eq(tasks.id, before.id))
      .returning();
    if (task === undefined) {
      throw new Error('Tarefa sumiu durante a gravação.');
    }
    return { task, unchanged: false };
  });
}
