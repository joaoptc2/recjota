import 'server-only';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import type { RequestContext } from '@/server/authz/context';
import { settingPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { settings } from '@/server/db/schema';
import { NotFoundError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { LOGO_MAX_INPUT_PIXELS } from '@/server/modules/clients/logo-image';
import { CLIENT_MESSAGES } from '@/server/modules/clients/rules';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import { getStorage } from '@/server/storage';
import { defaultWatermark, GALLERY_MESSAGES, type WatermarkConfig } from '@/shared/rules/galleries';
import { LOGO_MAX_BYTES, LOGO_MAX_SIDE } from '@/shared/schemas/clients';
import { agencyWatermarkDefaultSchema, watermarkConfigSchema } from '@/shared/schemas/galleries';

/**
 * Marca d'água padrão da agência e logo (ESPEC-FASES-2-4, F.3.3 e F.3.4; Configurações ›
 * Galerias). Ficam em `settings` com `client_id` nulo, nas chaves `galleries.watermark_default`
 * (`WatermarkConfig`) e `galleries.watermark_logo` (`{ sha256 }`), gravadas aqui com upsert
 * `ON CONFLICT (key, client_id)` — **não** por `writeAgencySetting`, que só aceita as três chaves
 * do Laravel. Só quem tem `settings.manage` muda (owner e admin).
 *
 * A galeria nova copia o padrão (mudar o padrão não mexe nas existentes). O logo fica em
 * `agencia/marca-dagua/<sha256>.webp` e nunca é sobrescrito: um logo novo é outro arquivo, e as
 * galerias que usam o anterior continuam com ele.
 */

export const GALLERY_SETTING_KEYS = Object.freeze({
  watermarkDefault: 'galleries.watermark_default',
  watermarkLogo: 'galleries.watermark_logo',
} as const);

/** Pasta dos logos da marca d'água (A.12: área da agência, fora de `clients/`). */
export const WATERMARK_LOGO_DIR = 'agencia/marca-dagua';

/** Campo do arquivo no envio do logo. */
export const WATERMARK_LOGO_FIELD = 'logo';

const SHA256_HEX = /^[0-9a-f]{64}$/;

export function watermarkLogoPath(sha256: string): string {
  if (!SHA256_HEX.test(sha256)) {
    throw new Error('Hash de logo da marca d’água inválido.');
  }
  return `${WATERMARK_LOGO_DIR}/${sha256}.webp`;
}

async function readAgencySetting(db: DbOrTx, key: string): Promise<unknown> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.key, key), isNull(settings.clientId)))
    .limit(1);
  return row?.value ?? null;
}

async function writeGallerySetting(db: DbOrTx, key: string, value: unknown): Promise<void> {
  await db
    .insert(settings)
    .values({ key, value, clientId: null })
    .onConflictDoUpdate({
      target: [settings.key, settings.clientId],
      set: { value, updatedAt: sql`now()` },
    });
}

/**
 * A marca padrão salva, ou a de fábrica ("{AGÊNCIA} · PROVA", 25%, médio). Valor salvo que não
 * passa no Zod (editado à mão, versão antiga) vale como não salvo.
 */
export async function readAgencyWatermarkDefault(db: DbOrTx = getDb()): Promise<WatermarkConfig> {
  const stored = watermarkConfigSchema.safeParse(
    await readAgencySetting(db, GALLERY_SETTING_KEYS.watermarkDefault),
  );
  if (stored.success) {
    return stored.data;
  }
  const branding = await getAgencyBranding({ db });
  return defaultWatermark(branding.name);
}

/** O logo atual da marca d'água (`{ sha256 }`), ou `null` sem logo enviado. */
export async function readWatermarkLogo(db: DbOrTx = getDb()): Promise<{ sha256: string } | null> {
  const value = await readAgencySetting(db, GALLERY_SETTING_KEYS.watermarkLogo);
  const sha256 = (value as { sha256?: unknown } | null)?.sha256;
  return typeof sha256 === 'string' && SHA256_HEX.test(sha256) ? { sha256 } : null;
}

/** Bytes do logo de um hash (`null` se o arquivo não está no armazenamento). */
export async function loadWatermarkLogo(sha256: string): Promise<Buffer | null> {
  try {
    return await readFile(getStorage().absolutePath(watermarkLogoPath(sha256)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

/** O logo de uma marca de logo existe no armazenamento? (Marca de texto: sempre.) */
export async function watermarkLogoAvailable(config: WatermarkConfig): Promise<boolean> {
  if (config.kind !== 'logo') {
    return true;
  }
  return (await getStorage().stat(watermarkLogoPath(config.logoSha256))) !== null;
}

/** Recusa a marca de logo cujo arquivo não está no armazenamento (422 no campo da marca). */
export async function assertWatermarkUsable(config: WatermarkConfig): Promise<void> {
  if (!(await watermarkLogoAvailable(config))) {
    throw ValidationError.field('watermark', GALLERY_MESSAGES.watermarkLogoMissing);
  }
}

function assertCanManageAgencySettings(ctx: RequestContext): void {
  assertCan(ctx, settingPolicy, 'update', { clientId: null });
}

/** "Salvar marca d'água padrão" (Configurações › Galerias): vale para as galerias novas. */
export async function saveAgencyWatermarkDefault(
  ctx: RequestContext,
  input: unknown,
): Promise<{ watermark: WatermarkConfig; message: string }> {
  assertCanManageAgencySettings(ctx);
  const { watermark } = parseInput(agencyWatermarkDefaultSchema, input);
  await assertWatermarkUsable(watermark);
  await writeGallerySetting(getDb(), GALLERY_SETTING_KEYS.watermarkDefault, watermark);
  return { watermark, message: GALLERY_MESSAGES.watermarkDefaultSaved };
}

const WATERMARK_LOGO_MIME = Object.freeze(['image/png', 'image/webp'] as const);

/**
 * Prepara o logo enviado: PNG ou WebP de até 2 MB (a transparência é o que faz a marca de logo
 * funcionar; JPEG não tem), orientado, reduzido a no máximo 512 px e gravado em WebP com alfa.
 */
export async function prepareWatermarkLogo(file: unknown): Promise<Buffer> {
  if (!(file instanceof Blob) || file.size === 0) {
    throw ValidationError.field(WATERMARK_LOGO_FIELD, CLIENT_MESSAGES.logoRequired);
  }
  if (file.size > LOGO_MAX_BYTES) {
    throw ValidationError.field(WATERMARK_LOGO_FIELD, CLIENT_MESSAGES.logoTooLarge);
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const detected = await fileTypeFromBuffer(bytes);
  if (
    detected === undefined ||
    !(WATERMARK_LOGO_MIME as readonly string[]).includes(detected.mime)
  ) {
    throw ValidationError.field(WATERMARK_LOGO_FIELD, GALLERY_MESSAGES.watermarkLogoWrongType);
  }
  try {
    return await sharp(bytes, { limitInputPixels: LOGO_MAX_INPUT_PIXELS, animated: false })
      .rotate()
      .ensureAlpha()
      .resize(LOGO_MAX_SIDE, LOGO_MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90, alphaQuality: 100 })
      .toBuffer();
  } catch (error) {
    logger.warn(
      { err: error, mime: detected.mime },
      "Logo da marca d'água não pôde ser convertido",
    );
    throw ValidationError.field(WATERMARK_LOGO_FIELD, CLIENT_MESSAGES.logoUnreadable);
  }
}

/**
 * "Enviar logo" da marca d'água: grava em `agencia/marca-dagua/<sha256>.webp` (o mesmo logo de
 * novo não regrava nada) e passa a ser o logo atual. Devolve o hash, que a marca de logo guarda.
 */
export async function uploadWatermarkLogo(
  ctx: RequestContext,
  file: unknown,
): Promise<{ sha256: string; message: string }> {
  assertCanManageAgencySettings(ctx);
  const webp = await prepareWatermarkLogo(file);
  const sha256 = createHash('sha256').update(webp).digest('hex');
  const relative = watermarkLogoPath(sha256);
  const storage = getStorage();
  if ((await storage.stat(relative)) === null) {
    await storage.write(relative, webp);
  }
  await writeGallerySetting(getDb(), GALLERY_SETTING_KEYS.watermarkLogo, { sha256 });
  return { sha256, message: GALLERY_MESSAGES.watermarkLogoSaved };
}

/** O logo atual, para a tela de Configurações (só quem muda as configurações da agência). */
export async function getWatermarkLogo(ctx: RequestContext): Promise<Buffer> {
  assertCanManageAgencySettings(ctx);
  const current = await readWatermarkLogo();
  const content = current === null ? null : await loadWatermarkLogo(current.sha256);
  if (content === null) {
    throw new NotFoundError(GALLERY_MESSAGES.watermarkLogoMissing);
  }
  return content;
}
