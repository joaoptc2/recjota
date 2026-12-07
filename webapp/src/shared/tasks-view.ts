import type { TaskPriority } from './enums/task-priority';
import type { TaskStatus } from './enums/task-status';

/**
 * Formas do que o servidor entrega ao quadro de tarefas — só ULID, nunca id
 * inteiro. Código puro: os componentes cliente importam daqui, não de
 * `src/server`.
 */

export const TASKS_PATH = '/painel/tarefas';

/** `/painel/tarefas?cliente=…&mine=1` (o `mine` do `#[Url]`, TELAS-056). */
export function tasksHref(state: { cliente?: string | null; mine?: boolean } = {}): string {
  const params = new URLSearchParams();
  if (state.cliente) params.set('cliente', state.cliente);
  if (state.mine) params.set('mine', '1');
  const search = params.toString();
  return search === '' ? TASKS_PATH : `${TASKS_PATH}?${search}`;
}

/** Um cartão do quadro (POSTS-199): sem prioridade nem descrição, como no Laravel (POSTS-200). */
export interface TaskCard {
  ulid: string;
  title: string;
  status: TaskStatus;
  /** "{cliente}" ou "{cliente} · {responsável}". */
  metaLine: string;
  /** "05/03/2026" ou "atrasada · 05/03/2026" no fuso do cliente; nulo sem prazo. */
  dueLabel: string | null;
  overdue: boolean;
  /** `update` na TaskPolicy (`tasks.manage` no cliente): arrastar e o menu "Mover". */
  movable: boolean;
}

export interface TaskColumn {
  status: TaskStatus;
  label: string;
  tasks: TaskCard[];
}

export interface TaskAssigneeOption {
  ulid: string;
  name: string;
}

export interface TaskPriorityOption {
  value: TaskPriority;
  label: string;
}

/** Retorno do "mover para a coluna" (arrastar ou menu). */
export interface TaskMoveData {
  ulid: string;
  status: TaskStatus;
}
