import 'server-only';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { fileTypeFromFile } from 'file-type';
import { getCurrentUser } from '@/server/auth/current-user';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import { buildRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure } from '@/server/lib/action-result';
import { PayloadTooLargeError, RateLimitedError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { assertSameOrigin } from '@/server/lib/request-guards';
import { isUlid, newUlid } from '@/server/lib/ulid';
import { quoteAcceptanceAttachmentTarget } from '@/server/modules/commercial/attachments';
import { imageConsentAttachmentTarget } from '@/server/modules/consents/files';
import {
  financeEntryAttachmentTarget,
  financeInvoiceAttachmentTarget,
} from '@/server/modules/finance/files';
import {
  discardReceived,
  type ReceivedFile,
  receiveToTemporary,
  UploadInterruptedError,
  UploadWriteError,
} from '@/server/modules/media/upload-stream';
import { getStorage } from '@/server/storage';
import { cleanUploadedFilename, MEDIA_FILENAME_MAX } from '@/shared/rules/media';
import {
  ATTACHMENT_FORMATS,
  type AttachmentKind,
  type AttachmentTarget,
} from './attachment-formats';

export * from './attachment-formats';

/**
 * A segunda porta de entrada de arquivo (ESPEC-FASES-2-4, A.12; passo C3): **anexos** (comprovante,
 * print, PDF; XML de nota na Fase 4), por `POST /api/anexos/enviar?alvo=<alvo>&id=<ulid>`, com o
 * corpo = o próprio arquivo (não multipart) e o nome em `X-Filename`. A mídia (foto e vídeo)
 * continua na porta de `/api/midia/enviar`.
 *
 * - O caminho fica **fora do matcher** do `src/proxy.ts` (o proxy guardaria o corpo inteiro em
 *   memória até 3 MB e cortaria o resto em silêncio); por isso a regra do domínio do site e a mesma
 *   origem são conferidas aqui.
 * - **Autoriza antes de ler o corpo**: mesma origem, sessão, alvo conhecido, `authorize` do alvo
 *   (policy + estado) e o limite `commercialUpload` por pessoa; recusado, o corpo é cancelado sem ser
 *   lido.
 * - `Content-Length` acima do teto → 413 sem ler (`receiveToTemporary`); sem cabeçalho, o stream é
 *   cortado no teto.
 * - O tipo vem dos bytes (`fileTypeFromFile`; XML por inspeção do começo do texto), nunca do nome nem
 *   do `Content-Type`: tipo fora da lista → 415 e o temporário é apagado.
 * - Guarda em `<destino>/<uploadUlid>.<ext>` e devolve `{ uploadUlid }`; o caso de uso que usa o
 *   anexo acha o arquivo por `findAttachmentUpload` com o mesmo destino (só ULIDs saem do servidor;
 *   o caminho, nunca).
 */

export const ATTACHMENT_MESSAGES = Object.freeze({
  sessionExpired: 'Sua sessão terminou. Entre de novo e envie o arquivo outra vez.',
  unknownTarget:
    'Este envio não é aceito aqui. Atualize a página e use o botão de anexar da própria tela.',
  unreadable: 'O envio foi interrompido antes do fim. Confira a conexão e envie o arquivo de novo.',
  writeFailed:
    'Não foi possível gravar o arquivo no servidor. Tente de novo em alguns minutos; se continuar, avise o suporte.',
  tooMany: 'Muitos envios em pouco tempo. Espere alguns minutos e tente de novo.',
  received: 'Arquivo recebido.',
});

export const ATTACHMENT_TARGETS: Readonly<Record<string, AttachmentTarget>> = Object.freeze({
  // Fase 3 (comercial, C3)
  quote_acceptance: quoteAcceptanceAttachmentTarget,
  // Fase 4 (financeiro, F4-4): comprovante/boleto do título e PDF/XML da nota
  finance_entry: financeEntryAttachmentTarget,
  finance_invoice: financeInvoiceAttachmentTarget,
  // Fase 5 (autorizações de imagem, C1): o termo assinado; o nome original é descartado
  image_consent: imageConsentAttachmentTarget,
});

/**
 * O nome original do arquivo (`X-Filename`, codificado com `encodeURIComponent`), limpo e cortado
 * em 255 caracteres; sem o cabeçalho, "arquivo". Só informativo (o nome guardado é o ULID).
 */
function originalNameOf(request: Request): string {
  const raw = request.headers.get('x-filename');
  let decoded = raw;
  if (raw !== null) {
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      // Mantém o texto como veio.
    }
  }
  const name = cleanUploadedFilename(decoded) ?? 'arquivo';
  return [...name].slice(0, MEDIA_FILENAME_MAX).join('');
}

export interface UploadedAttachmentData {
  uploadUlid: string;
  kind: AttachmentKind;
  size: number;
  /** O que o `register` do alvo devolveu (Fase 4). */
  [extra: string]: unknown;
}

/** O começo do arquivo parece XML (declaração ou primeira tag), depois do BOM e de espaços? */
export function looksLikeXml(head: Buffer): boolean {
  const text = head
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart();
  return /^<\?xml[\s?]/i.test(text) || /^<[A-Za-z_][\w.:-]*[\s>/]/.test(text);
}

/**
 * O tipo real do arquivo pelos bytes. XML só quando o alvo aceita XML (inspeção dos primeiros 1 KB);
 * desconhecido → `null`.
 */
export async function detectAttachmentKind(
  absolutePath: string,
  accepted: readonly AttachmentKind[],
): Promise<AttachmentKind | null> {
  const detected = await fileTypeFromFile(absolutePath);
  const byMime: Record<string, AttachmentKind> = {
    'application/pdf': 'pdf',
    'image/jpeg': 'jpeg',
    'image/png': 'png',
    'image/webp': 'webp',
    'application/xml': 'xml',
    'text/xml': 'xml',
  };
  const kind = detected === undefined ? null : (byMime[detected.mime] ?? null);
  if (kind !== null) {
    return kind;
  }
  if (detected === undefined && accepted.includes('xml')) {
    const handle = await open(absolutePath, 'r');
    try {
      const buffer = Buffer.alloc(1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return looksLikeXml(buffer.subarray(0, bytesRead)) ? 'xml' : null;
    } finally {
      await handle.close();
    }
  }
  return null;
}

function failure(message: string, status: number): ActionResult<UploadedAttachmentData> {
  return { ok: false, message, errors: {}, status };
}

/**
 * O envio inteiro (o route handler só chama isto). Autoriza antes de ler; recebe em stream; confere
 * o tipo; guarda; responde o `ActionResult` com o `uploadUlid`.
 */
export async function receiveAttachmentRequest(
  request: Request,
): Promise<ActionResult<UploadedAttachmentData>> {
  let received: ReceivedFile | null = null;
  let stored: string | null = null;
  let bodyRead = false;
  let targetName = '';
  try {
    assertSameOrigin(request);
    const user = await getCurrentUser();
    if (user === null) {
      return failure(ATTACHMENT_MESSAGES.sessionExpired, 401);
    }
    const ctx = await buildRequestContext(user);
    const url = new URL(request.url);
    targetName = url.searchParams.get('alvo') ?? '';
    const target = Object.hasOwn(ATTACHMENT_TARGETS, targetName)
      ? ATTACHMENT_TARGETS[targetName]
      : undefined;
    if (target === undefined) {
      return failure(ATTACHMENT_MESSAGES.unknownTarget, 404);
    }
    const destination = await target.authorize(
      ctx,
      url.searchParams.get('id') ?? '',
      url.searchParams,
    );
    const kinds = destination.kinds ?? target.kinds;
    const maxBytes = destination.maxBytes ?? target.maxBytes;
    const messages = destination.messages ?? target.messages;
    const originalName = originalNameOf(request);
    const limit = await consumeRateLimit(
      target.rateLimit ?? RATE_LIMITS.commercialUpload,
      `user:${user.id}`,
    );
    if (limit.limited) {
      throw new RateLimitedError(limit.retryAfterSeconds, ATTACHMENT_MESSAGES.tooMany);
    }

    bodyRead = true;
    try {
      received = await receiveToTemporary(request.body, {
        maxBytes,
        declaredLength: request.headers.get('content-length'),
      });
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        return failure(messages.tooLarge, 413);
      }
      throw error;
    }
    const kind = await detectAttachmentKind(received.path, kinds);
    if (kind === null || !kinds.includes(kind)) {
      return failure(messages.badType, 415);
    }
    const uploadUlid = newUlid();
    const relative = `${destination.directory}/${uploadUlid}.${ATTACHMENT_FORMATS[kind].extension}`;
    await getStorage().moveIn(received.path, relative);
    stored = relative;
    const size = received.size;
    received = null;
    let extra: Record<string, unknown> = {};
    if (target.register !== undefined) {
      extra = await target.register(ctx, {
        uploadUlid,
        relativePath: relative,
        kind,
        size,
        sha256: await sha256OfStoredFile(relative),
        originalName,
        params: url.searchParams,
      });
    }
    stored = null;
    logger.info(
      { alvo: target.name, client_id: destination.clientId, upload: uploadUlid, kind, size },
      'Anexo recebido',
    );
    return {
      ok: true,
      message: ATTACHMENT_MESSAGES.received,
      data: { ...extra, uploadUlid, kind, size },
    };
  } catch (error) {
    if (error instanceof UploadWriteError) {
      logger.error(
        { code: error.code, syscall: error.syscall, alvo: targetName },
        'Anexo: não foi possível gravar o arquivo na pasta temporária',
      );
      return failure(ATTACHMENT_MESSAGES.writeFailed, 500);
    }
    if (error instanceof UploadInterruptedError) {
      return failure(ATTACHMENT_MESSAGES.unreadable, 400);
    }
    return actionFailure(error);
  } finally {
    await discardReceived(received);
    if (stored !== null) {
      // O registro do alvo recusou (ou caiu): o arquivo guardado não fica órfão.
      await getStorage().delete(stored);
    }
    if (!bodyRead) {
      // Recusado antes de ler: o corpo não é guardado nem lido.
      await request.body?.cancel().catch(() => undefined);
    }
  }
}

/** SHA-256 (hex) de um arquivo do storage, em stream. */
export async function sha256OfStoredFile(relative: string): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(getStorage().absolutePath(relative));
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

export interface FoundAttachmentUpload {
  relativePath: string;
  kind: AttachmentKind;
  size: number;
  sha256: string;
}

/**
 * O anexo enviado antes (`uploadUlid`) dentro da pasta do alvo, com tamanho e SHA-256 — para o caso
 * de uso que o usa (o aceite informado, C5) gravar o caminho e o hash. ULID malformado ou arquivo
 * ausente → `null`.
 */
export async function findAttachmentUpload(
  target: Pick<AttachmentTarget, 'kinds'>,
  directory: string,
  uploadUlid: string,
): Promise<FoundAttachmentUpload | null> {
  if (!isUlid(uploadUlid)) {
    return null;
  }
  const storage = getStorage();
  for (const kind of target.kinds) {
    const relativePath = `${directory}/${uploadUlid}.${ATTACHMENT_FORMATS[kind].extension}`;
    const info = await storage.stat(relativePath);
    if (info !== null) {
      return {
        relativePath,
        kind,
        size: info.size,
        sha256: await sha256OfStoredFile(relativePath),
      };
    }
  }
  return null;
}
