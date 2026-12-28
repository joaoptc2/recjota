import { defineEnum } from './define';

/** Por onde a escolha chegou (ESPEC-FASES-2-4, F.3.1). Só do webapp. */
const base = defineEnum(
  'GallerySubmissionChannel',
  {
    Link: 'link',
    Portal: 'portal',
    Agency: 'agency',
  },
  {
    link: 'Pelo link',
    portal: 'Pelo portal',
    agency: 'Pela agência',
  },
);
export type GallerySubmissionChannel = (typeof base.values)[number];

export const GallerySubmissionChannel = Object.freeze({ ...base });
