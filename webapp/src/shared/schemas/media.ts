import { z } from 'zod';
import { MEDIA_FOLDER_NAME_MAX } from '../rules/media';
import { stripUnsafeCharacters } from '../rules/text';

/**
 * Formulários da biblioteca. Pastas não têm tela no Laravel (MIDIA-037): a
 * decisão de criá-las está em docs/ARQUITETURA.md ("Fase B — mídia").
 */

export const FOLDER_NAME_REQUIRED = 'Dê um nome à pasta.';
export const FOLDER_NAME_TOO_LONG = `O nome da pasta pode ter no máximo ${MEDIA_FOLDER_NAME_MAX} caracteres.`;

export const mediaFolderNameSchema = z.object({
  name: z
    .string(FOLDER_NAME_REQUIRED)
    // Espaços repetidos viram um; controle (o NUL derrubava a gravação com 500) e direção saem.
    .transform((value) => stripUnsafeCharacters(value.replace(/\s+/g, ' ')).trim())
    .pipe(z.string().min(1, FOLDER_NAME_REQUIRED).max(MEDIA_FOLDER_NAME_MAX, FOLDER_NAME_TOO_LONG)),
});

const ulidLike = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/i);

/** Ações em lote (mover, excluir): de 1 a 100 mídias por vez. */
export const mediaSelectionSchema = z.object({
  assetUlids: z
    .array(ulidLike, 'Escolha ao menos uma mídia e tente de novo.')
    .min(1, 'Escolha ao menos uma mídia e tente de novo.')
    .max(100, 'Escolha no máximo 100 mídias por vez.'),
});
