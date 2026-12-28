import { defineEnum } from './define';

/** Atalhos do pedido de ajuste numa foto (ESPEC-FASES-2-4, F.3.1). Só do webapp. */
const base = defineEnum(
  'GalleryCommentShortcut',
  {
    Lighten: 'lighten',
    RetouchSkin: 'retouch_skin',
    Crop: 'crop',
    Straighten: 'straighten',
    Swap: 'swap',
  },
  {
    lighten: 'Clarear',
    retouch_skin: 'Retocar pele',
    crop: 'Cortar',
    straighten: 'Endireitar',
    swap: 'Trocar por outra parecida',
  },
);
export type GalleryCommentShortcut = (typeof base.values)[number];

export const GalleryCommentShortcut = Object.freeze({ ...base });
