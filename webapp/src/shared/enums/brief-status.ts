import { defineEnum } from './define';

/** Situação do briefing (`../app/Support/Enums/BriefStatus.php`). */
export const BriefStatus = defineEnum(
  'BriefStatus',
  {
    Draft: 'draft',
    Submitted: 'submitted',
    InProgress: 'in_progress',
    Done: 'done',
    Archived: 'archived',
  },
  {
    draft: 'Rascunho',
    submitted: 'Enviado',
    in_progress: 'Em produção',
    done: 'Atendido',
    archived: 'Arquivado',
  },
);
export type BriefStatus = (typeof BriefStatus.values)[number];
