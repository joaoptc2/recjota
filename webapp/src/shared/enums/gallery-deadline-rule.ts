import { defineEnum } from './define';

/** O que acontece quando o prazo de escolha vence (ESPEC-FASES-2-4, F.3.1). Só do webapp. */
const base = defineEnum(
  'GalleryDeadlineRule',
  {
    KeepOpen: 'keep_open',
    Lock: 'lock',
  },
  {
    keep_open: 'Continuar aberta e avisar a agência',
    lock: 'Travar a escolha',
  },
);
export type GalleryDeadlineRule = (typeof base.values)[number];

export const GalleryDeadlineRule = Object.freeze({ ...base });
