import { defineEnum } from './define';

/** Rede social da conta (`SocialPlatform.php`). */
const base = defineEnum(
  'SocialPlatform',
  {
    Instagram: 'instagram',
    Facebook: 'facebook',
    TikTok: 'tiktok',
    LinkedIn: 'linkedin',
  },
  {
    instagram: 'Instagram',
    facebook: 'Facebook',
    tiktok: 'TikTok',
    linkedin: 'LinkedIn',
  },
);
export type SocialPlatform = (typeof base.values)[number];

export const SocialPlatform = Object.freeze({
  ...base,

  /** Plataformas com publisher implementado. As demais ficam para fases futuras. */
  isPublishable(platform: SocialPlatform): boolean {
    return platform === base.Instagram;
  },
});
