import { defineEnum } from './define';

/**
 * Papel de uma pessoa na aprovação de um cliente (ESPEC-FASE-5, A-D1 e A.6): o que ela faz em cada
 * pedido, separado do papel da conta e dos módulos. Pessoa com conta: `client_user.approval_role`
 * (nulo = papel derivado de hoje, `effectiveApprovalRole`); pessoa sem conta: `approval_guests.role`
 * (frente A). Só do webapp (fora do `parity.test.ts`).
 */
export const ApprovalRole = defineEnum(
  'ApprovalRole',
  {
    Decider: 'decider',
    Reviewer: 'reviewer',
    Follower: 'follower',
  },
  {
    decider: 'Decide',
    reviewer: 'Revisa',
    follower: 'Acompanha',
  },
);
export type ApprovalRole = (typeof ApprovalRole.values)[number];
