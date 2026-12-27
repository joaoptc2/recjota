import { defineEnum } from './define';

/**
 * Situação do item do pedido de material (`material_request_items.status`, ESPEC-FASE-5, A-D23;
 * migration 0018). Só do webapp.
 */
export const MaterialItemStatus = defineEnum(
  'MaterialItemStatus',
  {
    Pending: 'pending',
    Sent: 'sent',
    Unavailable: 'unavailable',
    Accepted: 'accepted',
    Dismissed: 'dismissed',
  },
  {
    pending: 'Pendente',
    sent: 'Enviado',
    unavailable: 'Não tenho isso',
    accepted: 'Aceito',
    dismissed: 'Dispensado',
  },
);
export type MaterialItemStatus = (typeof MaterialItemStatus.values)[number];
