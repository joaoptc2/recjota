import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import type { MediaUploadArea } from '@/server/authz/modules';
import { withTransaction } from '@/server/db/client';
import { mediaAssets, mediaFolders } from '@/server/db/schema';
import { NotFoundError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { newUlid } from '@/server/lib/ulid';
import { type ClientRow, findClientByUlid } from '@/server/modules/clients/queries';
import { getStorage } from '@/server/storage';
import { MediaProcessingStatus, MediaSource } from '@/shared/enums';
import {
  cleanUploadedFilename,
  isAcceptedMediaMime,
  isVideoMime,
  MEDIA_FILENAME_MAX,
} from '@/shared/rules/media';
import { assertCanUploadToClient } from '../access';
import { enqueueDerivatives } from '../jobs';
import {
  detectMime,
  type MediaDimensions,
  MediaReadError,
  probeVideo,
  readImageDimensions,
} from '../media-tools';
import { findFolderInClient, type MediaAssetRow, type MediaFolderRow } from '../queries';
import { MEDIA_MESSAGES, originalRelativePath, safeStoredFilename } from '../rules';
import { discardReceived, type ReceivedFile } from '../upload-stream';

/** Campo do formulário de envio (erros por arquivo). */
export const UPLOAD_FIELD = 'arquivo';

export interface UploadTarget {
  client: ClientRow;
  folder: MediaFolderRow | null;
}

/**
 * Para onde vai o envio, conferido **antes** de ler o corpo: cliente por
 * ULID (inexistente → 404; fora do alcance ou sem `media.upload` nele → 403)
 * e pasta, que precisa ser desse cliente (MIDIA-339). `area` é a área de `media.upload` que a
 * origem do envio escolheu (`?origem=`, ESPEC-FASE-5 P-D6); sem ela, `biblioteca`.
 */
export async function resolveUploadTarget(
  ctx: RequestContext,
  input: { clientUlid: string; folderUlid: string | null; area?: MediaUploadArea },
): Promise<UploadTarget> {
  const client = await findClientByUlid(input.clientUlid);
  assertCanUploadToClient(ctx, client, input.area);
  const folder =
    input.folderUlid === null ? null : await findFolderInClient(ctx, client.id, input.folderUlid);
  return { client, folder };
}

/** Nome exibido: o original, limpo; acima de 255 caracteres é recusado (MIDIA-401). */
export function uploadDisplayName(raw: string | null | undefined): string {
  const name = cleanUploadedFilename(raw) ?? 'arquivo';
  if (name.length > MEDIA_FILENAME_MAX) {
    throw ValidationError.field(UPLOAD_FIELD, MEDIA_MESSAGES.filenameTooLong);
  }
  return name;
}

async function readDimensions(path: string, mime: string): Promise<MediaDimensions> {
  try {
    return isVideoMime(mime) ? await probeVideo(path) : await readImageDimensions(path);
  } catch (error) {
    if (error instanceof MediaReadError && error.reason === 'too_many_pixels') {
      throw ValidationError.field(UPLOAD_FIELD, MEDIA_MESSAGES.imageTooBig);
    }
    if (error instanceof MediaReadError && error.reason === 'tool_missing') {
      // Sem ffprobe (instalação fora do Docker): segue sem dimensões; o
      // worker tenta de novo ao gerar a miniatura.
      logger.error({ err: error }, 'ffprobe não encontrado: vídeo enviado sem dimensões');
      return { width: null, height: null, durationMs: null };
    }
    throw ValidationError.field(
      UPLOAD_FIELD,
      isVideoMime(mime) ? MEDIA_MESSAGES.videoUnreadable : MEDIA_MESSAGES.imageUnreadable,
    );
  }
}

export interface StoredMedia {
  asset: MediaAssetRow;
  /** Arquivo idêntico já estava na biblioteca do cliente: devolvido sem gravar nada. */
  duplicate: boolean;
  message: string;
}

/**
 * Upload para a biblioteca (`StoreUploadedMedia`, MIDIA-020), sobre o
 * arquivo já recebido em `STORAGE_PATH/tmp` (em stream, com teto):
 *
 * 1. destino conferido (cliente, `media.upload` no cliente, pasta do cliente);
 * 2. MIME real pela assinatura contra a allowlist (MIDIA-018, MIDIA-019):
 *    "não reconhecido" é recusado, nunca vira o tipo do navegador (MIDIA-406);
 * 3. dimensões (imagem pelo cabeçalho, já orientadas; vídeo pelo ffprobe,
 *    com a duração); imagem acima de 120 MP recusada com mensagem, antes de
 *    criar o registro (MIDIA-402);
 * 4. numa transação travada por cliente + SHA-256 (MIDIA-399): duplicata não
 *    excluída no cliente → devolve a existente (MIDIA-021); senão move o
 *    arquivo para `clients/<id>/midia/<ulid>-<nome-seguro>` e cria o registro
 *    `pending`;
 * 5. enfileira os derivados no worker (miniatura, preview e, em vídeo, o
 *    quadro de capa). Redis fora não desfaz o envio: a limpeza horária
 *    reenfileira o que ficou `pending`.
 *
 * O temporário é sempre apagado ao fim (sucesso, duplicata ou erro). Mídia
 * não é auditada (MIDIA-344).
 */
export async function storeUploadedMedia(
  ctx: RequestContext,
  input: {
    clientUlid: string;
    folderUlid: string | null;
    filename: string | null;
    file: ReceivedFile;
    area?: MediaUploadArea;
    /**
     * Destino já conferido por quem chama (envio do portal pelo item de um pedido de material,
     * `?pedido=`, ESPEC-FASE-5 A-D22, trilha A2): o usuário do cliente não passa pela regra da
     * biblioteca (só a agência envia para ela), e quem chama autorizou pelo item antes de ler o
     * corpo. Sem ele, `resolveUploadTarget` confere tudo, como sempre.
     */
    target?: UploadTarget;
  },
): Promise<StoredMedia> {
  const received = input.file;
  let moved: string | null = null;
  try {
    const { client, folder } = input.target ?? (await resolveUploadTarget(ctx, input));
    const filename = uploadDisplayName(input.filename);
    if (received.size === 0) {
      throw ValidationError.field(UPLOAD_FIELD, MEDIA_MESSAGES.unreadable);
    }
    const mime = await detectMime(received.path);
    if (!isAcceptedMediaMime(mime)) {
      throw ValidationError.field(UPLOAD_FIELD, MEDIA_MESSAGES.wrongType(mime));
    }
    const dimensions = await readDimensions(received.path, mime);

    const storage = getStorage();
    const result = await withTransaction(async (tx) => {
      // Dois envios do mesmo arquivo ao mesmo tempo não criam dois registros.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`media-upload:${client.id}:${received.sha256}`}, 0))`,
      );
      const [existing] = await tx
        .select()
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.clientId, client.id),
            eq(mediaAssets.checksum, received.sha256),
            isNull(mediaAssets.deletedAt),
          ),
        )
        .limit(1);
      if (existing !== undefined) {
        return { asset: existing, duplicate: true };
      }
      if (folder !== null) {
        const [stillThere] = await tx
          .select({ id: mediaFolders.id })
          .from(mediaFolders)
          .where(eq(mediaFolders.id, folder.id))
          .for('share')
          .limit(1);
        if (stillThere === undefined) {
          throw new NotFoundError(MEDIA_MESSAGES.folderNotFound);
        }
      }
      const ulid = newUlid();
      const relative = originalRelativePath(client.id, ulid, safeStoredFilename(filename, mime));
      try {
        await storage.moveIn(received.path, relative);
      } catch (error) {
        logger.error({ err: error, client: client.ulid }, 'Falha ao gravar o arquivo enviado');
        throw ValidationError.field(UPLOAD_FIELD, MEDIA_MESSAGES.writeFailed);
      }
      moved = relative;
      const [created] = await tx
        .insert(mediaAssets)
        .values({
          ulid,
          clientId: client.id,
          uploadedBy: ctx.user?.id ?? null,
          folderId: folder?.id ?? null,
          source: MediaSource.Upload,
          filename,
          mimeType: mime,
          sizeBytes: received.size,
          width: dimensions.width,
          height: dimensions.height,
          durationMs: dimensions.durationMs,
          checksum: received.sha256,
          localPath: relative,
          processingStatus: MediaProcessingStatus.Pending,
        })
        .returning();
      if (created === undefined) {
        throw new Error('Não foi possível gravar a mídia.');
      }
      return { asset: created, duplicate: false };
    });

    if (result.duplicate) {
      return { ...result, message: MEDIA_MESSAGES.duplicate(result.asset.filename) };
    }
    moved = null;
    try {
      await enqueueDerivatives(result.asset.id);
    } catch (error) {
      logger.warn(
        { err: error, asset: result.asset.ulid },
        'Não foi possível enfileirar a miniatura; a limpeza horária tenta de novo',
      );
    }
    return { ...result, message: MEDIA_MESSAGES.uploaded };
  } catch (error) {
    if (moved !== null) {
      // O banco falhou depois de mover o arquivo: ele não fica órfão no disco.
      await getStorage().delete(moved);
    }
    throw error;
  } finally {
    await discardReceived(received);
  }
}
