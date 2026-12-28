import { defineEnum } from './define';

/** Origem do arquivo da biblioteca (`../app/Support/Enums/MediaSource.php`). */
const base = defineEnum(
  'MediaSource',
  {
    Upload: 'upload',
    GoogleDrive: 'google_drive',
    OneDrive: 'onedrive',
    Url: 'url',
  },
  {
    upload: 'Upload',
    google_drive: 'Google Drive',
    onedrive: 'OneDrive',
    url: 'URL externa',
  },
);
export type MediaSource = (typeof base.values)[number];

export const MediaSource = Object.freeze({
  ...base,

  /** Origens cujo arquivo original vive fora do servidor (R8). */
  isExternal(source: MediaSource): boolean {
    return source !== base.Upload;
  },
});
