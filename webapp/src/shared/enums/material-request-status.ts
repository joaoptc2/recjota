import { defineEnum } from './define';

/**
 * Situação do pedido de material ao cliente (`material_requests.status`, ESPEC-FASE-5, A-D23;
 * migration 0018). "Para conferir", "Em andamento" e "Atrasado" são rótulos derivados. Só do webapp.
 */
export const MaterialRequestStatus = defineEnum(
  'MaterialRequestStatus',
  {
    Draft: 'draft',
    Open: 'open',
    Completed: 'completed',
    Canceled: 'canceled',
  },
  {
    draft: 'Rascunho',
    open: 'Aberto',
    completed: 'Concluído',
    canceled: 'Cancelado',
  },
);
export type MaterialRequestStatus = (typeof MaterialRequestStatus.values)[number];
