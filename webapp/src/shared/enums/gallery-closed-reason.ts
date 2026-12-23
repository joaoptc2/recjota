import { defineEnum } from './define';

/** Por que a galeria foi encerrada (ESPEC-FASES-2-4, F.3.1). Só do webapp. */
const base = defineEnum(
  'GalleryClosedReason',
  {
    Agency: 'agency',
    Expired: 'expired',
  },
  {
    agency: 'Encerrada pela agência',
    expired: 'Prazo de disponibilidade',
  },
);
export type GalleryClosedReason = (typeof base.values)[number];

export const GalleryClosedReason = Object.freeze({ ...base });
