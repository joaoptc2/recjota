import { defineEnum } from './define';

/**
 * Papel de quem revisa a galeria (ESPEC-FASES-2-4, F.3.1): quem decide monta a escolha
 * (compartilhada) e envia; quem sugere só sugere e comenta. No portal, o `client_admin` decide e o
 * `client_viewer` sugere. Só do webapp.
 */
const base = defineEnum(
  'GalleryReviewerRole',
  {
    Decider: 'decider',
    Reviewer: 'reviewer',
  },
  {
    decider: 'Decide e envia',
    reviewer: 'Sugere e comenta',
  },
);
export type GalleryReviewerRole = (typeof base.values)[number];

export const GalleryReviewerRole = Object.freeze({ ...base });
