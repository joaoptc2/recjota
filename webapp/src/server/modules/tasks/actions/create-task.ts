import 'server-only';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { clientPolicy, taskPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { tasks } from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone, findClientForForm } from '@/server/modules/clients/queries';
import { TaskStatus } from '@/shared/enums';
import { localInputToUtc } from '@/shared/rules/datetime';
import { completedAtFor, TASK_MESSAGES } from '@/shared/rules/tasks';
import { taskFormSchema } from '@/shared/schemas/tasks';
import { taskAssignees } from '../queries';
import type { TaskRow } from '../records';

/**
 * "Criar tarefa" (`TaskBoard::create` + `SaveTask`, POSTS-104, POSTS-109):
 * título obrigatório (até 255), responsável, prazo e prioridade; a tarefa
 * nasce "A fazer", com quem a criou. O prazo é digitado no fuso do cliente e
 * gravado em UTC (TELAS-059).
 *
 * Diferenças do Laravel: o cliente chega por ULID e é carregado **sem**
 * escopo — cliente alheio → 403 pela policy (no Laravel, 404 pelo escopo,
 * POSTS-162); malformado, inexistente ou arquivado → erro no campo. A
 * autorização confere `tasks.manage` **no cliente** (no Laravel, só a
 * permissão global do `create`). O responsável precisa ser da equipe da
 * agência com acesso ao cliente, ativo (no Laravel qualquer id passava,
 * POSTS-247); prioridade fora da lista é mensagem, não erro (POSTS-247).
 */
export async function createTask(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<TaskRow> {
  assertCan(ctx, taskPolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(taskFormSchema, input);
  return withTransaction(async (tx) => {
    const client = await findClientForForm(data.clientUlid, 'clientUlid', TASK_MESSAGES.client, tx);
    assertCan(ctx, clientPolicy, 'view', client);
    assertCan(ctx, taskPolicy, 'update', { clientId: client.id });

    let assigneeId: number | null = null;
    if (data.assignee !== null) {
      const people = isUlid(data.assignee) ? await taskAssignees(client.id, tx) : [];
      const person = people.find((candidate) => candidate.ulid === data.assignee);
      if (person === undefined) {
        throw ValidationError.field('assignee', TASK_MESSAGES.assignee);
      }
      assigneeId = person.id;
    }

    let dueAt: Date | null = null;
    if (data.dueAt !== null) {
      dueAt = localInputToUtc(data.dueAt, displayTimezone(client.timezone));
      if (dueAt === null) {
        throw ValidationError.field('dueAt', TASK_MESSAGES.dueAt);
      }
    }

    const [created] = await tx
      .insert(tasks)
      .values({
        clientId: client.id,
        title: data.title,
        description: null,
        assigneeId,
        createdBy: actor.id,
        dueAt,
        priority: data.priority,
        status: TaskStatus.Todo,
        completedAt: completedAtFor(TaskStatus.Todo, null, now),
      })
      .returning();
    if (created === undefined) {
      throw new Error('Não foi possível gravar a tarefa.');
    }
    return created;
  });
}
