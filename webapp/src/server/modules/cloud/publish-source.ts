import 'server-only';
import { randomBytes } from 'node:crypto';
import { rename, rm } from 'node:fs/promises';
import {
  CloudApiError,
  CloudDownloadTooLargeError,
  type CloudStorageFactory,
  getCloudStorage,
} from '@/server/integrations/cloud';
import { createLogger, type Logger } from '@/server/lib/logger';
import {
  type CloudPublishPreparer,
  cloudDownloadFailedError,
  cloudFileChangedError,
  cloudPublishTempRelative,
  MediaBridgeError,
} from '@/server/modules/media/public-url';
import type { MediaAssetRow } from '@/server/modules/media/queries';
import { getStorage } from '@/server/storage';
import { MediaSource } from '@/shared/enums';
import {
  CLOUD_IMPORT_MAX_BYTES,
  CLOUD_MESSAGES,
  CLOUD_PUBLISH_REUSE_MS,
} from '@/shared/rules/cloud';
import { cloudTokenSession } from './tokens';

/**
 * Leitor de origem da nuvem na publicação (`CloudSourceReader`, MIDIA-109 a MIDIA-111,
 * MIDIA-267, MIDIA-268, MIDIA-323, MIDIA-353, MIDIA-378, MIDIA-400; ponto de extensão
 * `PublicMediaBridge` do passo C2, seção 25). A conexão já foi conferida por quem chama
 * (`issuePublicMediaUrl`: inexistente → MIDIA-173, a refazer → MIDIA-174), **antes** de
 * qualquer reaproveitamento (decisão de MIDIA-353). Depois:
 *
 * - download recente da mesma mídia (até 2 h) em `STORAGE_PATH/tmp/nuvem-<ulid>.bin` →
 *   reaproveitado: a reexecução do job não baixa de novo (MIDIA-109, MIDIA-323);
 * - senão baixa com o token válido (renovando se preciso) para um parcial e renomeia: quem lê
 *   (a rota `/m/`) nunca vê o arquivo pela metade;
 * - falha da API → `MediaBridgeError` "Não foi possível baixar … do {provedor}: {mensagem
 *   acionável}" (MIDIA-175): permanente para autorização perdida (401 no download confirmado
 *   pela renovação marca a conexão `expired`, com o aviso), arquivo sumido e 403 do provedor
 *   (com o nosso token); **transitória** para rede, 5xx, 429, limite de uso da Google em 403
 *   (MIDIA-357), 401/403 da URL pré-assinada do OneDrive (sem o nosso token: reconectar não
 *   resolveria, a conexão não muda) e orçamento, e o post entra no retry de negócio
 *   (backoff 1m/5m/15m/1h/4h; no Laravel virava falha permanente, MIDIA-267);
 *   arquivo vazio → "original não encontrado" (MIDIA-111);
 * - SHA-256 diferente do gravado no import → recusa (decisão de MIDIA-400): o cliente aprovou
 *   a miniatura de outra versão.
 *
 * A Meta baixa o arquivo pela `/m/<token>`, que serve este temporário. O `release` da ponte
 * apaga o temporário quando a publicação termina (no Laravel ele ficava até o expurgo,
 * MIDIA-268); a limpeza horária `limpar-temporarios` apaga o que sobrar depois de 6 h.
 */
export function isCloudSource(source: string): boolean {
  return source === MediaSource.GoogleDrive || source === MediaSource.OneDrive;
}

export function cloudPublishPreparer(
  deps: { storage?: CloudStorageFactory; logger?: Logger } = {},
): CloudPublishPreparer {
  const log = deps.logger ?? createLogger({ module: 'cloud', action: 'publish' });
  return async (asset, connection, now) => {
    const files = getStorage();
    const relative = cloudPublishTempRelative(asset.ulid);
    const existing = await files.stat(relative);
    if (
      existing !== null &&
      existing.modifiedAt.getTime() > now.getTime() - CLOUD_PUBLISH_REUSE_MS
    ) {
      return relative;
    }
    const absolute = files.absolutePath(relative);
    const partial = `${absolute}.part-${randomBytes(6).toString('hex')}`;
    const factory = deps.storage ?? ((provider) => getCloudStorage(provider, { logger: log }));
    let downloaded: { size: number; sha256: string };
    try {
      // A pasta tmp/ existe (o envio a cria); garante mesmo assim.
      await files.temporaryPath('nuvem');
      // 401 com o token ainda válido: a renovação confirma e, recusada, a conexão vira `expired`
      // com o aviso antes da falha definitiva (MIDIA-262; `cloudTokenSession`).
      const session = cloudTokenSession(connection, { storage: factory, logger: log });
      downloaded = await session.call((token) =>
        factory(connection.provider).download(token, asset.externalFileId ?? '', partial, {
          maxBytes: CLOUD_IMPORT_MAX_BYTES,
        }),
      );
    } catch (error) {
      await rm(partial, { force: true });
      if (error instanceof CloudApiError) {
        log.warn(
          {
            asset_id: asset.id,
            provedor: connection.provider,
            permanente: error.isPermanent(),
            erro: error.message,
          },
          'Ponte: download da nuvem falhou',
        );
        // Instabilidade (rede, 5xx, 429, limite de uso em 403, 401/403 da URL pré-assinada,
        // orçamento) → retry de negócio do post; autorização perdida, arquivo sumido e 403 do
        // provedor (com o nosso token) → falha de vez (MIDIA-267, MIDIA-357, divergências da
        // seção 26).
        throw cloudDownloadFailedError(
          asset,
          connection.provider,
          error.actionableMessage(),
          error.isPermanent(),
        );
      }
      if (error instanceof CloudDownloadTooLargeError) {
        throw cloudDownloadFailedError(
          asset,
          connection.provider,
          CLOUD_MESSAGES.tooLargeDownloaded(asset.filename, connection.provider),
        );
      }
      throw error;
    }
    if (downloaded.size === 0) {
      await rm(partial, { force: true });
      throw MediaBridgeError.sourceMissing(asset);
    }
    if (asset.checksum !== null && asset.checksum !== downloaded.sha256) {
      await rm(partial, { force: true });
      throw cloudFileChangedError(asset, connection.provider);
    }
    await rename(partial, absolute);
    return relative;
  };
}

/** Apaga o temporário da publicação de uma mídia da nuvem (o `release` da ponte). */
export async function releaseCloudPublishFile(asset: Pick<MediaAssetRow, 'ulid' | 'source'>) {
  if (isCloudSource(asset.source)) {
    await getStorage().delete(cloudPublishTempRelative(asset.ulid));
  }
}
