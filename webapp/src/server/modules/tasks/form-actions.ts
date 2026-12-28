import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formFields } from '@/server/lib/action-result';
import { taskCreatedMessage, taskMovedMessage, taskUnchangedMessage } from '@/shared/rules/tasks';
import { TASK_FORM_FIELDS } from '@/shared/schemas/tasks';
import type { TaskMoveData } from '@/shared/tasks-view';
import { createTask } from './actions/create-task';
import { moveTask } from './actions/move-task';

/**
 * Funções prontas para as Server Actions do quadro de tarefas: recebem o que
 * o navegador mandou, chamam o caso de uso e devolvem `ActionResult` em
 * pt-BR (nunca erro 500 por entrada estranha). O retorno do sucesso aparece
 * na tela (no Laravel, criar e mover não diziam nada, TELAS-428).
 */

const FIELDS = Object.values(TASK_FORM_FIELDS);

/** "Criar tarefa": devolve os valores digitados no erro (nunca o cliente oculto alterado). */
export async function createTaskAction(formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, FIELDS);
  try {
    const ctx = await getRequestContext();
    const task = await createTask(ctx, fields);
    return { ok: true, message: taskCreatedMessage(task.title) };
  } catch (error) {
    const values: Record<string, string> = {};
    for (const name of FIELDS) {
      values[name] = fields[name] ?? '';
    }
    return actionFailure(error, { values });
  }
}

/** Mover para a coluna (arrastar ou menu "Mover"). */
export async function moveTaskAction(
  taskUlid: unknown,
  status: unknown,
  now: Date = new Date(),
): Promise<ActionResult<TaskMoveData>> {
  try {
    const ctx = await getRequestContext();
    const { task, unchanged } = await moveTask(ctx, { taskUlid, status }, now);
    return {
      ok: true,
      message: unchanged
        ? taskUnchangedMessage(task.title, task.status)
        : taskMovedMessage(task.title, task.status),
      data: { ulid: task.ulid, status: task.status },
    };
  } catch (error) {
    return actionFailure(error);
  }
}
