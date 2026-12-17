import { defineEnum } from './define';

/**
 * Situação dos derivados (miniatura, preview, quadro de capa) de uma mídia.
 * **Só no webapp** (não existe no Laravel, que gerava as miniaturas na
 * própria requisição e não tinha ffmpeg): o envio grava `pending` e o job
 * `generate-media-derivatives` do worker passa para `ready` ou `failed`.
 * Linhas importadas do Laravel ficam com o padrão da coluna (`ready`).
 */
const base = defineEnum(
  'MediaProcessingStatus',
  {
    Pending: 'pending',
    Ready: 'ready',
    Failed: 'failed',
  },
  {
    pending: 'Processando',
    ready: 'Pronta',
    failed: 'Sem miniatura',
  },
);
export type MediaProcessingStatus = (typeof base.values)[number];

export const MediaProcessingStatus = Object.freeze({ ...base });
