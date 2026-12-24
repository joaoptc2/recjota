import 'server-only';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import {
  LOGO_ACCEPTED_MIME,
  LOGO_FIELD,
  LOGO_MAX_BYTES,
  LOGO_MAX_SIDE,
} from '@/shared/schemas/clients';
import { CLIENT_MESSAGES } from './rules';

export { LOGO_FIELD };

/**
 * Teto de pixels da imagem de entrada (o sharp recusa acima disso antes de
 * decodificar): uma imagem pequena em bytes mas enorme em pixels não estoura
 * a memória do servidor.
 */
export const LOGO_MAX_INPUT_PIXELS = 50_000_000;

/**
 * Valida o arquivo enviado e devolve a logo em WebP. Erros viram
 * `ValidationError` no campo `logo`, com mensagem que diz o que fazer.
 */
export async function prepareLogo(file: unknown): Promise<Buffer> {
  if (!(file instanceof Blob) || file.size === 0) {
    throw ValidationError.field(LOGO_FIELD, CLIENT_MESSAGES.logoRequired);
  }
  if (file.size > LOGO_MAX_BYTES) {
    throw ValidationError.field(LOGO_FIELD, CLIENT_MESSAGES.logoTooLarge);
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const detected = await fileTypeFromBuffer(bytes);
  if (
    detected === undefined ||
    !(LOGO_ACCEPTED_MIME as readonly string[]).includes(detected.mime)
  ) {
    throw ValidationError.field(LOGO_FIELD, CLIENT_MESSAGES.logoWrongType);
  }
  try {
    return await sharp(bytes, { limitInputPixels: LOGO_MAX_INPUT_PIXELS })
      .rotate()
      .resize(LOGO_MAX_SIDE, LOGO_MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90 })
      .toBuffer();
  } catch (error) {
    logger.warn({ err: error, mime: detected.mime }, 'Logo enviada não pôde ser convertida');
    throw ValidationError.field(LOGO_FIELD, CLIENT_MESSAGES.logoUnreadable);
  }
}
