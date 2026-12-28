import { defineEnum } from './define';

/**
 * O que o link mágico deixa fazer (ESPEC-FASE-5, A-D6; migration 0018): decidir, só comentar ou só
 * ver. Gravado na emissão (`approval_links.access`); links de antes e importados ficam `decide`, o
 * link de hoje. Só do webapp (fora do `parity.test.ts`).
 */
export const ApprovalLinkAccess = defineEnum(
  'ApprovalLinkAccess',
  {
    Decide: 'decide',
    Comment: 'comment',
    View: 'view',
  },
  {
    decide: 'Decide',
    comment: 'Só comenta',
    view: 'Só vê',
  },
);
export type ApprovalLinkAccess = (typeof ApprovalLinkAccess.values)[number];
