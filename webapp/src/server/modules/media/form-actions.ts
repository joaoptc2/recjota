import 'server-only';
import { z } from 'zod';
import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext, getRequestContext } from '@/server/authz/context';
import { isClient } from '@/server/authz/policy';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import { DomainError, PayloadTooLargeError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { assertSameOrigin } from '@/server/lib/request-guards';
import {
  attachUploadedItem,
  type GalleryUploadRole,
  parseGalleryUploadRole,
  resolveGalleryUploadTarget,
} from '@/server/modules/galleries/actions/items';
import { uploadToMaterialItemRequest } from '@/server/modules/material-requests/upload';
import { UPLOAD_FILENAME_HEADER } from '@/shared/media-routes';
import { MATERIAL_MESSAGES } from '@/shared/rules/material-requests';
import { MEDIA_MAX_UPLOAD_BYTES } from '@/shared/rules/media';
import { UPLOAD_ORIGIN_AREA, type UploadOrigin } from './access';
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
  /** Com `?galeria=`: a foto entrou na galeria (ou foi pareada como editada). */
  attached?: boolean;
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

/** `?origem=` do envio (ESPEC-FASE-5, P-D6); vazio = `biblioteca`. */
const uploadOriginSchema = z.enum(
  Object.keys(UPLOAD_ORIGIN_AREA) as [UploadOrigin, ...UploadOrigin[]],
);

const UNKNOWN_ORIGIN =
  'Não foi possível saber de onde veio este envio. Recarregue a página e envie o arquivo de novo.';

/**
 * De onde vem o envio: com `galeria=` é `galeria` à força; com `pedido=`, `pedido` à força; senão o
 * `origem=` (padrão `biblioteca`). A origem escolhe a área de `media.upload` (A.3): quem tem
 * Galerias e não tem Biblioteca envia para a galeria e não para a Biblioteca.
 */
function uploadOrigin(url: URL): UploadOrigin | null {
  if (url.searchParams.get('galeria')) {
    return 'galeria';
  }
  if (url.searchParams.get('pedido')) {
    return 'pedido';
  }
  const raw = url.searchParams.get('origem');
  if (raw === null || raw === '') {
    return 'biblioteca';
  }
  const parsed = uploadOriginSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * "Enviar arquivos" (`POST /api/midia/enviar?cliente=<ulid>&pasta=<ulid>`,
 * um arquivo por requisição, corpo = o arquivo, nome no cabeçalho
 * `X-Filename`). Na ordem: mesma origem (CSRF), sessão (sem ela, 401 com
 * mensagem), destino e permissão (403/404) e nome — tudo **antes** de ler o
 * corpo —, depois o corpo em stream para a pasta temporária com teto de
 * 100 MB (acima: 413 com a mensagem, sem ler o resto) e o caso de uso.
 *
 * Com `pedido=<ULID do item>`, o envio vai ao item do pedido de material
 * (`uploadToMaterialItemRequest`, trilha A2): é o único caminho do usuário do cliente, que sem ele
 * recebe 403 com o próximo passo ("Abra Pedidos e escolha o item").
 *
 * Com `galeria=<ulid>` (e `papel=final` para as editadas), também antes de ler o corpo: a galeria
 * existe, é do mesmo cliente e a pessoa pode montá-la (ESPEC-FASES-2-4, F.9). Gravada a mídia
 * (duplicata inclusive), ela entra na galeria (`attachUploadedItem`); a recusa da galeria (escolha
 * já enviada, galeria encerrada, teto) volta com a mensagem dela e o status — a foto ficou na
 * biblioteca, e a mensagem diz isso.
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
    const origin = uploadOrigin(url);
    if (origin === null) {
      return failure(UNKNOWN_ORIGIN, 422);
    }
    if (origin === 'pedido') {
      // Envio ao item de um pedido de material (trilha A2): o fluxo cuida do próprio corpo.
      bodyRead = true;
      return await uploadToMaterialItemRequest(request, ctx, url);
    }
    if (isClient(ctx)) {
      // O portal não tem biblioteca: os arquivos do cliente entram pelo item de um pedido (A-D22).
      return failure(MATERIAL_MESSAGES.noOrder, 403);
    }
    const area = UPLOAD_ORIGIN_AREA[origin];
    clientUlid = url.searchParams.get('cliente') ?? '';
    const folderUlid = url.searchParams.get('pasta') || null;
    const target = await resolveUploadTarget(ctx, { clientUlid, folderUlid, area });
    const galleryUlid = url.searchParams.get('galeria') || null;
    let galleryRole: GalleryUploadRole | null = null;
    if (galleryUlid !== null) {
      galleryRole = parseGalleryUploadRole(url.searchParams.get('papel'));
      await resolveGalleryUploadTarget(ctx, { galleryUlid, clientId: target.client.id });
    }
    const filename = uploadDisplayName(decodeFilename(request.headers.get(UPLOAD_FILENAME_HEADER)));

    bodyRead = true;
    received = await receiveToTemporary(request.body, {
      maxBytes: MEDIA_MAX_UPLOAD_BYTES,
      declaredLength: request.headers.get('content-length'),
    });
    const file = received;
    received = null;
    const result = await storeUploadedMedia(ctx, { clientUlid, folderUlid, filename, file, area });
    if (galleryUlid !== null && galleryRole !== null) {
      try {
        const attached = await attachUploadedItem(
          ctx,
          { galleryUlid, role: galleryRole },
          {
            asset: {
              id: result.asset.id,
              ulid: result.asset.ulid,
              filename,
              mimeType: result.asset.mimeType,
            },
            duplicate: result.duplicate,
          },
        );
        return {
          ok: true,
          message: attached.message,
          data: {
            ulid: result.asset.ulid,
            filename: result.asset.filename,
            duplicate: result.duplicate,
            attached: attached.attached,
          },
        };
      } catch (error) {
        if (error instanceof DomainError && error.status !== 403) {
          return failure(error.message, error.status);
        }
        throw error;
      }
    }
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
