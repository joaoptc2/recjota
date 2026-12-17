import { defineEnum } from './define';

/** Situação da tarefa (`TaskStatus.php`). */
export const TaskStatus = defineEnum(
  'TaskStatus',
  {
    Todo: 'todo',
    Doing: 'doing',
    Review: 'review',
    Done: 'done',
  },
  {
    todo: 'A fazer',
    doing: 'Em andamento',
    review: 'Em revisão',
    done: 'Concluída',
  },
);
export type TaskStatus = (typeof TaskStatus.values)[number];
