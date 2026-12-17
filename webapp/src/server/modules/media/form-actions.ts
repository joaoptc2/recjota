import 'server-only';
import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext, getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import { PayloadTooLargeError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { assertSameOrigin } from '@/server/lib/request-guards';
import { UPLOAD_FILENAME_HEADER } from '@/shared/media-routes';
import { MEDIA_MAX_UPLOAD_BYTES } from '@/shared/rules/media';
import { deleteMediaAssets } from './actions/delete-media';
import { createMediaFolder, deleteMediaFolder, renameMediaFolder } from './actions/folders';
import { moveMediaAssets } from './actions/move-media';
import {
  resolveUploadTarget,
  storeUploadedMedia,
  UPLOAD_FIELD,
  uploadDisplayName,
} from './actions/upload-media';
import { MEDIA_MESSAGES } from './rules';
import {
  discardReceived,
  type ReceivedFile,
  receiveToTemporary,
  UploadInterruptedError,
  UploadWriteError,
} from './upload-stream';

/**
 * Funções prontas para as Server Actions e para o route handler do envio do
 * módulo de mídia: chamam o caso de uso e devolvem `ActionResult` em pt-BR.
 */

export interface UploadedMediaData {
  ulid: string;
  filename: string;
  duplicate: boolean;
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

function failure(message: string, status: number): ActionResult<UploadedMediaData> {
  return { ok: false, message, errors: { [UPLOAD_FIELD]: [message] }, status };
}

/**
 * "Enviar arquivos" (`POST /api/midia/enviar?cliente=<ulid>&pasta=<ulid>`,
 * um arquivo por requisição, corpo = o arquivo, nome no cabeçalho
 * `X-Filename`). Na ordem: mesma origem (CSRF), sessão (sem ela, 401 com
 * mensagem), destino e permissão (403/404) e nome — tudo **antes** de ler o
 * corpo —, depois o corpo em stream para a pasta temporária com teto de
 * 100 MB (acima: 413 com a mensagem, sem ler o resto) e o caso de uso.
 */
export async function uploadMediaRequest(
  request: Request,
): Promise<ActionResult<UploadedMediaData>> {
  let received: ReceivedFile | null = null;
  let bodyRead = false;
  let clientUlid = '';
  try {
    assertSameOrigin(request);
    const user = await getCurrentUser();
    if (user === null) {
      return failure(MEDIA_MESSAGES.sessionExpired, 401);
    }
    const ctx = await buildRequestContext(user);
    const url = new URL(request.url);
    clientUlid = url.searchParams.get('cliente') ?? '';
    const folderUlid = url.searchParams.get('pasta') || null;
    await resolveUploadTarget(ctx, { clientUlid, folderUlid });
    const filename = uploadDisplayName(decodeFilename(request.headers.get(UPLOAD_FILENAME_HEADER)));

    bodyRead = true;
    received = await receiveToTemporary(request.body, {
      maxBytes: MEDIA_MAX_UPLOAD_BYTES,
      declaredLength: request.headers.get('content-length'),
    });
    const file = received;
    received = null;
    const result = await storeUploadedMedia(ctx, { clientUlid, folderUlid, filename, file });
    return {
      ok: true,
      message: result.message,
      data: {
        ulid: result.asset.ulid,
        filename: result.asset.filename,
        duplicate: result.duplicate,
      },
    };
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return failure(MEDIA_MESSAGES.tooLarge, 413);
    }
    if (error instanceof UploadWriteError) {
      // Disco cheio, sem permissão ou E/S ao gravar o temporário: o arquivo não tem culpa
      // (MIDIA-126) e o operador precisa saber. No log vai o código, sem o caminho.
      logger.error(
        { code: error.code, syscall: error.syscall, client: clientUlid },
        'Envio: não foi possível gravar o arquivo na pasta temporária',
      );
      return failure(MEDIA_MESSAGES.writeFailed, 500);
    }
    if (error instanceof UploadInterruptedError) {
      return failure(MEDIA_MESSAGES.unreadable, 400);
    }
    // A tela mostra uma mensagem por arquivo, sem campos: a do campo vira a mensagem.
    return listFailure(error);
  } finally {
    await discardReceived(received);
    if (!bodyRead) {
      // Recusado antes de ler: o corpo não é guardado nem lido.
      await request.body?.cancel().catch(() => undefined);
    }
  }
}

const SELECTION_FIELD = 'midias';

/** Lista de ULIDs das mídias escolhidas (campos `midias` repetidos). */
function selectedUlids(formData: FormData): string[] {
  return formData
    .getAll(SELECTION_FIELD)
    .filter((value): value is string => typeof value === 'string');
}

/**
 * Falha de uma ação de lista (mover, excluir): o retorno vai no alerta do
 * topo, que não tem campo; erro de validação da seleção vira a própria
 * mensagem ("Escolha ao menos uma mídia...") em vez do texto genérico.
 */
function listFailure(error: unknown) {
  const failure = actionFailure(error);
  if (error instanceof ValidationError) {
    const first = Object.values(error.fieldErrors).flat()[0];
    return first === undefined ? failure : { ...failure, message: first };
  }
  return failure;
}

/** "Excluir" (uma ou várias mídias). */
export async function deleteMediaAction(
  clientUlid: string,
  formData: FormData,
): Promise<ActionResult<{ deleted: string[] }>> {
  try {
    const ctx = await getRequestContext();
    const result = await deleteMediaAssets(ctx, {
      clientUlid,
      assetUlids: selectedUlids(formData),
    });
    if (result.failures.length > 0) {
      return {
        ok: false,
        message: result.message,
        errors: {},
        status: result.deleted.length > 0 ? 207 : 409,
      };
    }
    return { ok: true, message: result.message, data: { deleted: result.deleted } };
  } catch (error) {
    return listFailure(error);
  }
}

/** "Mover para" (uma ou várias mídias; pasta vazia = fora de pastas). */
export async function moveMediaAction(
  clientUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await moveMediaAssets(ctx, {
      clientUlid,
      assetUlids: selectedUlids(formData),
      folderUlid: formText(formData, 'pasta') ?? null,
    });
    return { ok: true, message: result.message };
  } catch (error) {
    return listFailure(error);
  }
}

/** "Nova pasta". */
export async function createFolderAction(
  clientUlid: string,
  parentUlid: string | null,
  formData: FormData,
): Promise<ActionResult<{ ulid: string }>> {
  const name = formText(formData, 'name');
  try {
    const ctx = await getRequestContext();
    const result = await createMediaFolder(ctx, { clientUlid, parentUlid, name });
    return { ok: true, message: result.message, data: { ulid: result.folder.ulid } };
  } catch (error) {
    return actionFailure(error, { values: { name: name ?? '' } });
  }
}

/** "Renomear pasta". */
export async function renameFolderAction(
  folderUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const name = formText(formData, 'name');
  try {
    const ctx = await getRequestContext();
    const result = await renameMediaFolder(ctx, folderUlid, { name });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values: { name: name ?? '' } });
  }
}

/** "Excluir pasta": volta para a pasta-mãe (ou para a raiz da biblioteca). */
export async function deleteFolderAction(
  folderUlid: string,
): Promise<ActionResult<{ clientUlid: string; parentUlid: string | null }>> {
  try {
    const ctx = await getRequestContext();
    const result = await deleteMediaFolder(ctx, folderUlid);
    return {
      ok: true,
      message: result.message,
      data: { clientUlid: result.clientUlid, parentUlid: result.parentUlid },
    };
  } catch (error) {
    return actionFailure(error);
  }
}
