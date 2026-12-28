import { defineEnum } from './define';
import { MediaSource } from './media-source';

/** Provedor de nuvem (`../app/Support/Enums/CloudProvider.php`). */
const base = defineEnum(
  'CloudProvider',
  {
    GoogleDrive: 'google_drive',
    OneDrive: 'onedrive',
  },
  {
    google_drive: 'Google Drive',
    onedrive: 'OneDrive',
  },
);
export type CloudProvider = (typeof base.values)[number];

const SLUGS: Readonly<Record<CloudProvider, string>> = Object.freeze({
  google_drive: 'google',
  onedrive: 'microsoft',
});

const MEDIA_SOURCES: Readonly<Record<CloudProvider, MediaSource>> = Object.freeze({
  google_drive: MediaSource.GoogleDrive,
  onedrive: MediaSource.OneDrive,
});

export const CloudProvider = Object.freeze({
  ...base,

  /** Segmento de URL usado nas rotas de conexão e callback. */
  slug(provider: CloudProvider): string {
    return SLUGS[provider];
  },

  fromSlug(slug: string): CloudProvider | null {
    return base.values.find((provider) => SLUGS[provider] === slug) ?? null;
  },

  /** Origem de mídia correspondente na biblioteca. */
  mediaSource(provider: CloudProvider): MediaSource {
    return MEDIA_SOURCES[provider];
  },

  /** Chave da configuração (no Laravel, config/services.php; aqui, prefixo do env). */
  configKey(provider: CloudProvider): string {
    return SLUGS[provider];
  },
});
