import { z } from 'zod';
import { CLOUD_IMPORT_BATCH_MAX, CLOUD_ITEM_ID_MAX, CLOUD_MESSAGES } from '../rules/cloud';

/**
 * Entradas das ações da nuvem que chegam do navegador (ARQUITETURA, seção 26). Ids do
 * provedor são opacos: texto imprimível, sem controle nem espaço nas pontas, até 200
 * caracteres (o NUL nunca chega à consulta nem à URL do provedor).
 */
const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'Identificador inválido.');

// biome-ignore lint/suspicious/noControlCharactersInRegex: recusa controles C0/C1 no id do provedor
const ITEM_ID = /^[^\u0000-\u001f\u007f-\u009f\s][^\u0000-\u001f\u007f-\u009f]*$/;

export const cloudItemIdSchema = z
  .string()
  .min(1)
  .max(CLOUD_ITEM_ID_MAX)
  .regex(ITEM_ID, 'Identificador de arquivo inválido.');

export const cloudBrowseSchema = z.object({
  connectionUlid: ulid,
  folderId: cloudItemIdSchema.nullable(),
});

export const cloudImportSchema = z.object({
  connectionUlid: ulid,
  folderUlid: ulid.nullable(),
  fileIds: z
    .array(cloudItemIdSchema)
    .min(1, CLOUD_MESSAGES.nothingChosen)
    .max(CLOUD_IMPORT_BATCH_MAX, CLOUD_MESSAGES.tooManyAtOnce),
});

export const cloudImportStatusSchema = z.object({
  ids: z
    .array(z.string().regex(/^[A-Za-z0-9_-]{22}$/))
    .min(1)
    .max(CLOUD_IMPORT_BATCH_MAX * 3),
});
