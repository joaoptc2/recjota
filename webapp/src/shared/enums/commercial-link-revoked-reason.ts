import { defineEnum } from './define';

/**
 * Motivo da revogação do link do comercial (ESPEC-FASES-2-4, A.4 e G.3.2): o enum da área para
 * `commercial_links.revoked_reason`.
 */
const base = defineEnum(
  'CommercialLinkRevokedReason',
  {
    Superseded: 'superseded',
    Manual: 'manual',
    Reissued: 'reissued',
    Canceled: 'canceled',
    AccessRemoved: 'access_removed',
    Restore: 'restore',
  },
  {
    superseded: 'Versão substituída',
    manual: 'Desativado pela agência',
    reissued: 'Link reenviado',
    canceled: 'Documento cancelado',
    access_removed: 'Acesso removido',
    restore: 'Restauração do banco',
  },
);
export type CommercialLinkRevokedReason = (typeof base.values)[number];

export const CommercialLinkRevokedReason = base;
