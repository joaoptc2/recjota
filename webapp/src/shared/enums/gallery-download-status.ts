import { defineEnum } from './define';

/** Situação do .zip de uma liberação (ESPEC-FASES-2-4, F.3.1). Só do webapp. */
const base = defineEnum(
  'GalleryDownloadStatus',
  {
    Pending: 'pending',
    Ready: 'ready',
    Failed: 'failed',
    Expired: 'expired',
  },
  {
    pending: 'Preparando',
    ready: 'Pronto',
    failed: 'Falhou',
    expired: 'Expirado',
  },
);
export type GalleryDownloadStatus = (typeof base.values)[number];

export const GalleryDownloadStatus = Object.freeze({ ...base });
