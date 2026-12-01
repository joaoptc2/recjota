import { defineEnum } from './define';

/** Alcance do link mágico (`../app/Support/Enums/ApprovalLinkScope.php`). */
export const ApprovalLinkScope = defineEnum(
  'ApprovalLinkScope',
  {
    SinglePost: 'single_post',
    Batch: 'batch',
    Period: 'period',
  },
  {
    single_post: 'Post único',
    batch: 'Lote',
    period: 'Período',
  },
);
export type ApprovalLinkScope = (typeof ApprovalLinkScope.values)[number];
