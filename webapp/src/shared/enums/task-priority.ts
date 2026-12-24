import { defineEnum } from './define';

/** Prioridade da tarefa (`TaskPriority.php`). */
export const TaskPriority = defineEnum(
  'TaskPriority',
  {
    Low: 'low',
    Normal: 'normal',
    High: 'high',
    Urgent: 'urgent',
  },
  {
    low: 'Baixa',
    normal: 'Normal',
    high: 'Alta',
    urgent: 'Urgente',
  },
);
export type TaskPriority = (typeof TaskPriority.values)[number];
