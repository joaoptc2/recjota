import { defineEnum } from './define';

/** Tipo do item da galeria (ESPEC-FASES-2-4, F.3.1). Só do webapp. */
const base = defineEnum(
  'GalleryItemKind',
  {
    Photo: 'photo',
    Video: 'video',
  },
  {
    photo: 'Foto',
    video: 'Vídeo',
  },
);
export type GalleryItemKind = (typeof base.values)[number];

export const GalleryItemKind = Object.freeze({ ...base });
