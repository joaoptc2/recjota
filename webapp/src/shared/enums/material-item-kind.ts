import { defineEnum } from './define';

/**
 * Tipo do item do pedido de material (`material_request_items.kind`, ESPEC-FASE-5, A-D20; migration
 * 0018): foto ou vídeo (vai para a biblioteca do cliente) ou resposta escrita. PDF e vetor ficam
 * para depois (PENDENCIAS). Só do webapp.
 */
export const MaterialItemKind = defineEnum(
  'MaterialItemKind',
  {
    Media: 'media',
    Text: 'text',
  },
  {
    media: 'Foto ou vídeo',
    text: 'Texto',
  },
);
export type MaterialItemKind = (typeof MaterialItemKind.values)[number];
