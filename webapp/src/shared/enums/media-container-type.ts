import { defineEnum } from './define';

/**
 * Valor de media_type aceito por POST /{ig-user-id}/media
 * (`MediaContainerType.php`). Imagem única não envia o campo. Sem rótulo no
 * PHP: `label()` devolve o próprio valor.
 */
const base = defineEnum('MediaContainerType', {
  Image: 'IMAGE',
  Video: 'VIDEO',
  Reels: 'REELS',
  Stories: 'STORIES',
  Carousel: 'CAROUSEL',
});
export type MediaContainerType = (typeof base.values)[number];

export const MediaContainerType = Object.freeze({
  ...base,

  /** Imagem de feed é o padrão da API e não leva media_type no payload. */
  isSentToApi(type: MediaContainerType): boolean {
    return type !== base.Image;
  },
});
