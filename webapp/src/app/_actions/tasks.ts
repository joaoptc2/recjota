'use server';

import { refresh } from 'next/cache';
import type { ActionResult } from '@/server/lib/action-result';
import { createTaskAction, moveTaskAction } from '@/server/modules/tasks/form-actions';
import type { TaskMoveData } from '@/shared/tasks-view';

/**
 * Server Actions do quadro de tarefas: só repassam para
 * `src/server/modules/tasks/form-actions.ts` (casos de uso) e atualizam a tela
 * (`refresh()`) quando algo mudou — ou quando a recusa vem de um estado que
 * mudou por fora (tarefa excluída ou de cliente arquivado): a tela mostra o
 * que está gravado agora.
 */

export type TaskFormState = ActionResult | null;

export async function criarTarefa(
  _previous: TaskFormState,
  formData: FormData,
): Promise<TaskFormState> {
  const result = await createTaskAction(formData);
  if (result.ok) {
    refresh();
  }
  return result;
}

export async function moverTarefa(
  taskUlid: string,
  status: string,
): Promise<ActionResult<TaskMoveData>> {
  const result = await moveTaskAction(taskUlid, status);
  if (result.ok || result.status === 404) {
    refresh();
  }
  return result;
}
