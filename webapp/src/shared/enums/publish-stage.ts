import { defineEnum } from './define';

/** Etapa do motor de publicação registrada em publish_logs (Seção 8, `PublishStage.php`). */
export const PublishStage = defineEnum(
  'PublishStage',
  {
    Quota: 'quota',
    Container: 'container',
    Status: 'status',
    Publish: 'publish',
    Comment: 'comment',
  },
  {
    quota: 'Consulta de cota',
    container: 'Criação do container',
    status: 'Processamento da mídia',
    publish: 'Publicação',
    comment: 'Primeiro comentário',
  },
);
export type PublishStage = (typeof PublishStage.values)[number];
