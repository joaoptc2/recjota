import { defineEnum } from './define';

/**
 * status_code de um container de mídia do Instagram (Seção 7.1.4,
 * `ContainerStatusCode.php`). O motor só chama media_publish quando o
 * container está FINISHED; ERROR e EXPIRED são falhas permanentes daquele
 * container. Sem rótulo no PHP: `label()` devolve o próprio código.
 */
const base = defineEnum('ContainerStatusCode', {
  Expired: 'EXPIRED',
  Error: 'ERROR',
  Finished: 'FINISHED',
  InProgress: 'IN_PROGRESS',
  Published: 'PUBLISHED',
});
export type ContainerStatusCode = (typeof base.values)[number];

export const ContainerStatusCode = Object.freeze({
  ...base,

  isReady(code: ContainerStatusCode): boolean {
    return code === base.Finished;
  },

  isFailed(code: ContainerStatusCode): boolean {
    return code === base.Error || code === base.Expired;
  },

  isPending(code: ContainerStatusCode): boolean {
    return code === base.InProgress;
  },
});
