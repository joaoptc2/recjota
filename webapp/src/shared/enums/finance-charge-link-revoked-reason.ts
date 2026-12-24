import { defineEnum } from './define';

/**
 * Motivo da revogação do link de cobrança (`finance_charge_links.revoked_reason`; contrato de
 * A.4 da ESPEC-FASES-2-4, passo F4-2). Só do webapp. O lembrete emite um link novo e revoga só o
 * lembrete anterior do mesmo título (`reissued`); a guarda de restauração revoga de novo os links
 * emitidos depois do ponto (`restore`). A troca da chave Pix não revoga nada (o QR é montado na
 * hora) e a exclusão do cliente apaga em cascata.
 */
const base = defineEnum(
  'FinanceChargeLinkRevokedReason',
  {
    Manual: 'manual',
    Reissued: 'reissued',
    Restore: 'restore',
  },
  {
    manual: 'Desativado pela agência',
    reissued: 'Link reenviado',
    restore: 'Restauração do banco',
  },
);
export type FinanceChargeLinkRevokedReason = (typeof base.values)[number];

export const FinanceChargeLinkRevokedReason = Object.freeze({ ...base });
