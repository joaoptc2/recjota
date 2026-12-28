import 'server-only';
import { and, asc, eq } from 'drizzle-orm';
import { getCurrentUser } from '@/server/auth/current-user';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import {
  buildRequestContext,
  type RequestContext,
  requireContextUser,
} from '@/server/authz/context';
import { galleryPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { galleryItems, mediaAssets } from '@/server/db/schema';
import { type ActionResult, actionFailure } from '@/server/lib/action-result';
import {
  describeWait,
  NotFoundError,
  PayloadTooLargeError,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';
import { readFormDataWithLimit } from '@/server/lib/request-body';
import { assertSameOrigin } from '@/server/lib/request-guards';
import { CLIENT_MESSAGES } from '@/server/modules/clients/rules';
import { getStorage } from '@/server/storage';
import { GalleryItemKind } from '@/shared/enums';
import { GALLERY_MESSAGES, type WatermarkConfig } from '@/shared/rules/galleries';
import { LOGO_REQUEST_MAX_BYTES } from '@/shared/schemas/clients';
import { watermarkConfigSchema } from '@/shared/schemas/galleries';
import { assertClientActive, findGalleryByUlid, findItemByUlid } from './records';
import { renderWatermarkPreview } from './watermark';
import { loadWatermarkLogo, uploadWatermarkLogo, WATERMARK_LOGO_FIELD } from './watermark-settings';

/**
 * O que os route handlers da marca d'água chamam (ESPEC-FASES-2-4, F.6.1): a prévia ao vivo
 * (`GET /api/galerias/[ulid]/previa-marca?item=&config=`) e o envio do logo
 * (`POST /api/galerias/marca-dagua/logo`). Nenhuma regra fica no route handler.
 */

/** Tamanho máximo do JSON da marca na URL da prévia. */
const PREVIEW_CONFIG_MAX = 2000;

function parsePreviewConfig(raw: string | null, fallback: WatermarkConfig): WatermarkConfig {
  if (raw === null || raw.trim() === '') {
    return fallback;
  }
  if (raw.length > PREVIEW_CONFIG_MAX) {
    throw ValidationError.field('config', GALLERY_MESSAGES.previewConfigInvalid);
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw ValidationError.field('config', GALLERY_MESSAGES.previewConfigInvalid);
  }
  const parsed = watermarkConfigSchema.safeParse(value);
  if (!parsed.success) {
    throw ValidationError.field(
      'config',
      parsed.error.issues[0]?.message ?? GALLERY_MESSAGES.previewConfigInvalid,
    );
  }
  return parsed.data;
}

/**
 * Prévia da marca numa foto da galeria (WebP de 800 px, montado na hora, sem gravar): `update` na
 * galeria, 30 por usuário a cada 10 minutos. Sem `item`, usa a primeira foto; sem `config`, a
 * marca atual da galeria. Foto de outra galeria → 404; vídeo → 422.
 */
export async function watermarkPreviewForGallery(
  ctx: RequestContext,
  galleryUlid: string,
  input: { itemUlid: string | null; config: string | null },
): Promise<Buffer> {
  const actor = requireContextUser(ctx);
  const gallery = await findGalleryByUlid(galleryUlid);
  assertCan(ctx, galleryPolicy, 'update', gallery);
  await assertClientActive(getDb(), gallery.clientId);
  const config = parsePreviewConfig(input.config, gallery.watermark);

  let itemId: number;
  let kind: GalleryItemKind;
  let itemUlid: string;
  if (input.itemUlid !== null && input.itemUlid !== '') {
    const found = await findItemByUlid(input.itemUlid);
    if (found.item.galleryId !== gallery.id) {
      throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
    }
    itemId = found.item.id;
    kind = found.item.kind;
    itemUlid = found.item.ulid;
  } else {
    const [first] = await getDb()
      .select({ id: galleryItems.id, kind: galleryItems.kind, ulid: galleryItems.ulid })
      .from(galleryItems)
      .where(
        and(eq(galleryItems.galleryId, gallery.id), eq(galleryItems.kind, GalleryItemKind.Photo)),
      )
      .orderBy(asc(galleryItems.position), asc(galleryItems.id))
      .limit(1);
    if (first === undefined) {
      throw new NotFoundError(GALLERY_MESSAGES.previewPhotoOnly);
    }
    itemId = first.id;
    kind = first.kind;
    itemUlid = first.ulid;
  }
  if (kind !== GalleryItemKind.Photo) {
    throw ValidationError.field('item', GALLERY_MESSAGES.previewPhotoOnly);
  }

  const limit = await consumeRateLimit(RATE_LIMITS.watermarkPreview, `user:${actor.id}`);
  if (limit.limited) {
    throw new RateLimitedError(
      limit.retryAfterSeconds,
      `Muitas prévias em pouco tempo. Espere ${describeWait(Math.max(1, Math.ceil(limit.retryAfterSeconds)))} e tente de novo.`,
    );
  }

  const [asset] = await getDb()
    .select({ localPath: mediaAssets.localPath, previewPath: mediaAssets.localPreviewPath })
    .from(galleryItems)
    .innerJoin(mediaAssets, eq(mediaAssets.id, galleryItems.mediaAssetId))
    .where(eq(galleryItems.id, itemId))
    .limit(1);
  const storage = getStorage();
  // A preview de 1080 px da biblioteca basta para 800 px e decodifica bem mais rápido.
  const candidates = [asset?.previewPath ?? null, asset?.localPath ?? null];
  let source: string | null = null;
  for (const relative of candidates) {
    if (relative !== null && (await storage.stat(relative)) !== null) {
      source = storage.absolutePath(relative);
      break;
    }
  }
  if (source === null) {
    throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
  }
  let logo: Buffer | null = null;
  if (config.kind === 'logo') {
    logo = await loadWatermarkLogo(config.logoSha256);
    if (logo === null) {
      throw ValidationError.field('config', GALLERY_MESSAGES.watermarkLogoMissing);
    }
  }
  return renderWatermarkPreview({ source, itemUlid, config, logo });
}

/**
 * "Enviar logo" da marca d'água (multipart, campo `logo`, até 2 MB): mesma origem, sessão,
 * `settings.manage`. Route handler (não Server Action) pelo mesmo motivo da logo do cliente: o
 * corpo é lido com teto próprio e o arquivo grande recebe 413 com a mensagem do campo.
 */
export async function uploadWatermarkLogoRequest(
  request: Request,
): Promise<ActionResult<{ sha256: string }>> {
  try {
    assertSameOrigin(request);
    const user = await getCurrentUser();
    if (user === null) {
      return {
        ok: false,
        message: 'Sua sessão terminou. Entre de novo para enviar o logo.',
        errors: {},
        status: 401,
      };
    }
    const ctx = await buildRequestContext(user);
    const formData = await readFormDataWithLimit(
      request,
      LOGO_REQUEST_MAX_BYTES,
      CLIENT_MESSAGES.logoRequired,
    );
    const result = await uploadWatermarkLogo(ctx, formData.get(WATERMARK_LOGO_FIELD));
    return { ok: true, message: result.message, data: { sha256: result.sha256 } };
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return {
        ok: false,
        message: CLIENT_MESSAGES.logoTooLarge,
        errors: { [WATERMARK_LOGO_FIELD]: [CLIENT_MESSAGES.logoTooLarge] },
        status: 413,
      };
    }
    return actionFailure(error);
  }
}
