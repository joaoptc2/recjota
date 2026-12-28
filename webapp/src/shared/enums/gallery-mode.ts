import { defineEnum } from './define';

/** Modo da galeria (ESPEC-FASES-2-4, F.3.1). Só do webapp. */
const base = defineEnum(
  'GalleryMode',
  {
    Selection: 'selection',
    Delivery: 'delivery',
  },
  {
    selection: 'Seleção e entrega',
    delivery: 'Só entrega',
  },
);
export type GalleryMode = (typeof base.values)[number];

export const GalleryMode = Object.freeze({ ...base });
