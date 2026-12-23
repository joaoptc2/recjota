import { defineEnum } from './define';

/**
 * Situação da prova (1600 px com marca d'água) e da grade (480 px) de um item (ESPEC-FASES-2-4,
 * F.3.1). Só do webapp: o envio grava `pending`, o job `generate-gallery-proof` passa para
 * `ready` ou `failed`; vídeo entra `ready` (a prova é o export leve que a equipe sobe).
 */
const base = defineEnum(
  'GalleryProofStatus',
  {
    Pending: 'pending',
    Ready: 'ready',
    Failed: 'failed',
  },
  {
    pending: 'Preparando',
    ready: 'Pronta',
    failed: 'Falhou',
  },
);
export type GalleryProofStatus = (typeof base.values)[number];

export const GalleryProofStatus = Object.freeze({ ...base });
