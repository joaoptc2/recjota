import 'server-only';
import { RATE_LIMITS, type RateLimitReservation, reserveRateLimit } from '@/server/auth/rate-limit';
import type { RequestContext } from '@/server/authz/context';
import { isClient } from '@/server/authz/policy';
import { type ActionResult, actionFailure } from '@/server/lib/action-result';
import { PayloadTooLargeError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import {
  storeUploadedMedia,
  UPLOAD_FIELD,
  uploadDisplayName,
} from '@/server/modules/media/actions/upload-media';
import { MEDIA_MESSAGES } from '@/server/modules/media/rules';
import {
  discardReceived,
  type ReceivedFile,
  receiveToTemporary,
  UploadInterruptedError,
  UploadWriteError,
} from '@/server/modules/media/upload-stream';
import { AppModule } from '@/shared/enums';
import { UPLOAD_FILENAME_HEADER } from '@/shared/media-routes';
import { MATERIAL_MESSAGES } from '@/shared/rules/material-requests';
import { MEDIA_MAX_UPLOAD_BYTES } from '@/shared/rules/media';
import { attachUploadToMaterialItem, prepareMaterialUpload } from './actions/files';

export interface MaterialUploadData {
  ulid: string;
  filename: string;
  duplicate: boolean;
  /** O arquivo conta para o item (falso: o mesmo arquivo já estava em outro item). */
  attached: boolean;
}

function failure(
  message: string,
  status: number,
  retryAfterSeconds?: number,
): ActionResult<MaterialUploadData> {
  return {
    ok: false,
    message,
    errors: { [UPLOAD_FIELD]: [message] },
    status,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  };
}

function decodeFilename(raw: string | null): string | null {
  if (raw === null) {
    return null;
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function declaredBytes(header: string | null): number {
  const value = header?.trim() ?? '';
  return /^\d+$/.test(value) ? Number(value) : 0;
}

/**
 * Envio de um arquivo ao item de um pedido de material (`POST
 * /api/midia/enviar?cliente=<ulid>&pedido=<ULID do item>`, ESPEC-FASE-5 A-D22 e revisão
 * adversarial; trilha A2). Chamado pelo `uploadMediaRequest` depois da mesma origem e da sessão.
 *
 * Antes de ler o corpo: item, quem envia, situação e limites (`prepareMaterialUpload`), nome e,
 * para o usuário do cliente, o teto de 50 arquivos por hora por pessoa (429 com a espera; os que
 * já subiram ficam). Depois: corpo em stream com o teto de 100 MB, gravação na pasta do pedido
 * (`storeUploadedMedia` com o destino já conferido) e a ligação ao item, que confere tudo de novo
 * sob a trava do pedido. Recusado depois de reservar a vez, a reserva volta (não gasta a cota).
 */
export async function uploadToMaterialItemRequest(
  request: Request,
  ctx: RequestContext,
  url: URL,
): Promise<ActionResult<MaterialUploadData>> {
  let received: ReceivedFile | null = null;
  let bodyRead = false;
  let reservation: RateLimitReservation | null = null;
  let kept = false;
  const itemUlid = url.searchParams.get('pedido') ?? '';
  try {
    const plan = await prepareMaterialUpload(ctx, {
      itemUlid,
      clientUlid: url.searchParams.get('cliente'),
      declaredBytes: declaredBytes(request.headers.get('content-length')),
    });
    const filename = uploadDisplayName(decodeFilename(request.headers.get(UPLOAD_FILENAME_HEADER)));
    if (isClient(ctx) && ctx.user !== null) {
      reservation = await reserveRateLimit(RATE_LIMITS.materialUpload, `pessoa:${ctx.user.ulid}`);
      if (reservation.limited) {
        const minutes = Math.max(1, Math.ceil(reservation.retryAfterSeconds / 60));
        reservation = null;
        return failure(MATERIAL_MESSAGES.rateLimited(minutes), 429, minutes * 60);
      }
    }

    bodyRead = true;
    received = await receiveToTemporary(request.body, {
      maxBytes: MEDIA_MAX_UPLOAD_BYTES,
      declaredLength: request.headers.get('content-length'),
    });
    const file = received;
    received = null;
    const stored = await storeUploadedMedia(ctx, {
      clientUlid: plan.target.client.ulid,
      folderUlid: plan.target.folder?.ulid ?? null,
      filename,
      file,
      area: AppModule.Briefings,
      target: plan.target,
    });
    const attached = await attachUploadToMaterialItem(ctx, {
      itemId: plan.found.item.id,
      asset: stored.asset,
      duplicate: stored.duplicate,
      agency: plan.agency,
    });
    kept = attached.attached && !stored.duplicate;
    return {
      ok: true,
      message: attached.message,
      data: {
        ulid: stored.asset.ulid,
        filename: stored.asset.filename,
        duplicate: stored.duplicate,
        attached: attached.attached,
      },
    };
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return failure(MEDIA_MESSAGES.tooLarge, 413);
    }
    if (error instanceof UploadWriteError) {
      logger.error(
        { code: error.code, syscall: error.syscall, item: itemUlid },
        'Envio por pedido: não foi possível gravar o arquivo na pasta temporária',
      );
      return failure(MEDIA_MESSAGES.writeFailed, 500);
    }
    if (error instanceof UploadInterruptedError) {
      return failure(MEDIA_MESSAGES.unreadable, 400);
    }
    const result = actionFailure(error);
    if (error instanceof ValidationError) {
      const first = Object.values(error.fieldErrors).flat()[0];
      return first === undefined ? result : { ...result, message: first };
    }
    return result;
  } finally {
    await discardReceived(received);
    if (!bodyRead) {
      await request.body?.cancel().catch(() => undefined);
    }
    if (reservation !== null && !kept) {
      await reservation.release().catch(() => undefined);
    }
  }
}
