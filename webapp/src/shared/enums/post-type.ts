import { PLATFORM_LIMITS } from '../rules/limits';
import { defineEnum } from './define';

/** Formato do post (`../app/Support/Enums/PostType.php`). */
const base = defineEnum(
  'PostType',
  {
    FeedImage: 'feed_image',
    FeedVideo: 'feed_video',
    Carousel: 'carousel',
    Reel: 'reel',
    Story: 'story',
  },
  {
    feed_image: 'Imagem no feed',
    feed_video: 'Vídeo no feed',
    carousel: 'Carrossel',
    reel: 'Reel',
    story: 'Story',
  },
);
export type PostType = (typeof base.values)[number];

export const PostType = Object.freeze({
  ...base,

  maxMediaItems(type: PostType): number {
    return type === base.Carousel ? PLATFORM_LIMITS.carouselMaxItems : 1;
  },

  /** O Instagram recusa carrossel com um item só (Seção 7.1.4). */
  minMediaItems(type: PostType): number {
    return type === base.Carousel ? PLATFORM_LIMITS.carouselMinItems : 1;
  },

  /** Stories só são publicáveis por contas Business (Seção 7.1.5). */
  requiresBusinessAccount(type: PostType): boolean {
    return type === base.Story;
  },

  acceptsCaption(type: PostType): boolean {
    return type !== base.Story;
  },
});
