import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { clients, cloudConnections, mediaAssets } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { DomainError } from '@/server/lib/errors';
import { signPayload, verifySignedPayload } from '@/server/lib/signed-url';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import { CloudProvider, ConnectionStatus, MediaSource } from '@/shared/enums';
import { detectMime } from './media-tools';
import type { MediaAssetRow } from './queries';

/**
 * Ponte de mídia pública na VPS (Adaptações para a VPS, item 1). A Meta só
 * baixa mídia por URL HTTPS pública com o `Content-Type` certo; no Laravel o
 * original era **copiado** para `public_html/media-tmp` e expurgado pelo
 * cron. Aqui não há cópia: a URL `/m/<token>.<ext>` é assinada com HMAC
 * (chave derivada da APP_KEY, propósito próprio), leva o ULID da mídia e o
 * MIME e vence em 6 a 7 h; o route handler serve o original direto do
 * `STORAGE_PATH`, com o `Content-Type` exato, `X-Robots-Tag: noindex` e sem
 * listagem. Token adulterado, de outro propósito ou vencido não serve nada.
 *
 * Regras mantidas do Laravel: allowlist pelo MIME **real** lido do original
 * (`image/jpeg`, `image/png`, `video/mp4`, `video/quicktime`, MIDIA-113),
 * conferida **antes** de emitir a URL; a extensão vem do MIME, nunca do
 * nome; toda falha é erro **permanente** de publicação, com a mensagem de
 * `MediaBridgeFailed` (MIDIA-123, MIDIA-170 a MIDIA-175). Sem cópia não há
 * expurgo, varredura de órfãs nem `.htaccess` (MIDIA-112, MIDIA-114 a
 * MIDIA-120, MIDIA-122): a URL expira sozinha.
 *
 * Mesma URL dentro da mesma hora: o vencimento é o início da hora + 7 h, então
 * a reexecução do job de publicação na mesma hora recebe a mesma URL (como a
 * cópia válida era reaproveitada, MIDIA-112) e a URL vale de 6 a 7 h.
 */

export const PUBLIC_MEDIA_PURPOSE = 'media-public';
export const PUBLIC_MEDIA_PATH = '/m';
/** Validade mínima da URL (o Laravel usava `MEDIA_BRIDGE_TTL_HOURS` = 6). */
export const PUBLIC_MEDIA_TTL_HOURS = 6;

/** MIME aceito pela Meta → extensão da URL (`PublicMediaBridge::MIME_EXTENSIONS`). */
export const META_MIME_EXTENSIONS = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
} as const);
export type MetaMime = keyof typeof META_MIME_EXTENSIONS;
const META_MIMES = Object.keys(META_MIME_EXTENSIONS) as [MetaMime, ...MetaMime[]];

function isMetaMime(value: string | null): value is MetaMime {
  return value !== null && Object.hasOwn(META_MIME_EXTENSIONS, value);
}

/**
 * Falha da ponte (`MediaBridgeFailed`): permanente para a publicação (não
 * adianta repetir o job); a mensagem diz o que aconteceu e o que fazer.
 * A única exceção é o download da nuvem que falhou por instabilidade (rede,
 * 5xx, 429, orçamento): `permanent = false`, e o post entra no retry de
 * negócio (divergência de MIDIA-267, seção 26).
 */
export class MediaBridgeError extends DomainError {
  readonly permanent: boolean;

  constructor(message: string, code: string, permanent = true) {
    super(message, { code, status: 422 });
    this.name = 'MediaBridgeError';
    this.permanent = permanent;
  }

  /** MIDIA-170. */
  static unsupportedMime(asset: Pick<MediaAssetRow, 'filename'>, mime: string | null) {
    return new MediaBridgeError(
      `O arquivo "${asset.filename}" é do tipo ${mime ?? 'desconhecido'}, que o Instagram não aceita. Envie a mídia como ${META_MIMES.join(', ')} e substitua o arquivo no post.`,
      'media_bridge_unsupported_mime',
    );
  }

  /** MIDIA-171. */
  static sourceMissing(asset: Pick<MediaAssetRow, 'filename'>) {
    return new MediaBridgeError(
      `O arquivo original de "${asset.filename}" não foi encontrado no servidor. Envie a mídia novamente e substitua o arquivo no post.`,
      'media_bridge_source_missing',
    );
  }

  /** MIDIA-172. */
  static sourceNotSupported(asset: Pick<MediaAssetRow, 'filename' | 'source'>) {
    const label = MediaSource.is(asset.source) ? MediaSource.label(asset.source) : null;
    return new MediaBridgeError(
      `A mídia "${asset.filename}" vem de ${label ?? 'origem desconhecida'}, origem que ainda não pode ser publicada automaticamente. Envie o arquivo por upload e substitua-o no post.`,
      'media_bridge_source_not_supported',
    );
  }

  /** MIDIA-173. */
  static cloudConnectionMissing(asset: Pick<MediaAssetRow, 'filename' | 'source'>) {
    const label = MediaSource.is(asset.source) ? MediaSource.label(asset.source) : null;
    return new MediaBridgeError(
      `A mídia "${asset.filename}" veio do ${label ?? 'nuvem'}, mas a conexão com essa conta não existe mais. Reconecte a nuvem na página do cliente e importe o arquivo de novo.`,
      'media_bridge_cloud_connection_missing',
    );
  }

  /** MIDIA-174. */
  static cloudConnectionBroken(
    asset: Pick<MediaAssetRow, 'filename'>,
    connection: Pick<
      typeof cloudConnections.$inferSelect,
      'provider' | 'accountEmail' | 'accountName' | 'lastError'
    >,
  ) {
    const provider = CloudProvider.label(connection.provider);
    const label = connection.accountEmail ?? connection.accountName ?? provider;
    return new MediaBridgeError(
      `A mídia "${asset.filename}" está no ${provider} (${label}), mas essa conexão precisa ser refeita: ${connection.lastError ?? 'clique em "Reconectar" na página do cliente.'}`,
      'media_bridge_cloud_connection_broken',
    );
  }
}

/**
 * MIDIA-175: o download do Drive/OneDrive falhou (mensagem acionável do provedor). Com
 * `permanent = false` (instabilidade do provedor), a publicação tenta de novo pelo backoff de
 * negócio em vez de falhar de vez (MIDIA-267).
 */
export function cloudDownloadFailedError(
  asset: Pick<MediaAssetRow, 'filename'>,
  provider: CloudProvider,
  actionable: string,
  permanent = true,
): MediaBridgeError {
  return new MediaBridgeError(
    `Não foi possível baixar "${asset.filename}" do ${CloudProvider.label(provider)}: ${actionable}`,
    permanent ? 'media_bridge_cloud_download_failed' : 'media_bridge_cloud_download_unavailable',
    permanent,
  );
}

/**
 * MIDIA-400 (decisão, seção 26): o arquivo mudou no provedor depois do import (o SHA-256 do
 * download não é o gravado na biblioteca) — o cliente aprovou outra versão. A saída funciona:
 * escolher o arquivo de novo no seletor da nuvem confere o conteúdo e cria a versão nova como
 * outra mídia (`runCloudImport`), que entra no post no lugar da anterior.
 */
export function cloudFileChangedError(
  asset: Pick<MediaAssetRow, 'filename'>,
  provider: CloudProvider,
): MediaBridgeError {
  const label = CloudProvider.label(provider);
  return new MediaBridgeError(
    `O arquivo "${asset.filename}" foi alterado no ${label} depois de entrar na biblioteca, e o cliente aprovou a versão anterior. Escolha o arquivo de novo em "Escolher do ${label}" (a versão nova entra como outra mídia), troque a mídia no post e peça a aprovação outra vez.`,
    'media_bridge_cloud_file_changed',
  );
}

/** Vencimento da URL: início da hora + 7 h (vale de 6 a 7 h; mesma URL na mesma hora). */
export function publicMediaExpiry(now: Date = new Date()): Date {
  const hour = 3_600_000;
  return new Date(Math.floor(now.getTime() / hour) * hour + (PUBLIC_MEDIA_TTL_HOURS + 1) * hour);
}

const tokenPayload = z.object({
  u: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  m: z.enum(META_MIMES),
});

export interface PublicMediaUrl {
  url: string;
  expiresAt: Date;
  mime: MetaMime;
}

/** Temporário da publicação de uma mídia da nuvem (`STORAGE_PATH/tmp`, limpo de hora em hora). */
export function cloudPublishTempRelative(assetUlid: string): string {
  return `tmp/nuvem-${assetUlid}.bin`;
}

type CloudConnectionRow = typeof cloudConnections.$inferSelect;

/**
 * Prepara o original de uma mídia da nuvem para a Meta baixar: grava (ou reaproveita) o
 * download em `cloudPublishTempRelative(ulid)` e devolve o caminho relativo. Vem do módulo da
 * nuvem (seção 26); sem ele, a origem nuvem não publica.
 */
export type CloudPublishPreparer = (
  asset: MediaAssetRow,
  connection: CloudConnectionRow,
  now: Date,
) => Promise<string>;

/**
 * Confere a mídia e emite a URL pública para a Meta (equivale ao
 * `PublicMediaBridge::publish` + leitor de origem, MIDIA-107, MIDIA-108,
 * MIDIA-110, MIDIA-113). Origem `upload`: o original precisa existir no
 * disco; origem da nuvem: a conexão precisa existir e estar saudável **antes**
 * de qualquer reaproveitamento (MIDIA-353) e o original é baixado pelo
 * `cloud` (o módulo da nuvem) para `STORAGE_PATH/tmp`; `url`: não publica.
 */
export async function issuePublicMediaUrl(
  asset: MediaAssetRow,
  options: { now?: Date; db?: DbOrTx; cloud?: CloudPublishPreparer } = {},
): Promise<PublicMediaUrl> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  let relative: string | null;
  if (asset.source === MediaSource.GoogleDrive || asset.source === MediaSource.OneDrive) {
    const [connection] =
      asset.externalAccountId === null || asset.externalFileId === null
        ? []
        : await db
            .select()
            .from(cloudConnections)
            // Sem usuário (job de publicação): contexto de sistema explícito.
            .where(
              and(
                tenantScope(systemContext(), cloudConnections.clientId),
                eq(cloudConnections.id, asset.externalAccountId),
              ),
            )
            .limit(1);
    if (connection === undefined) {
      throw MediaBridgeError.cloudConnectionMissing(asset);
    }
    if (!ConnectionStatus.isHealthy(connection.status)) {
      throw MediaBridgeError.cloudConnectionBroken(asset, connection);
    }
    if (options.cloud === undefined) {
      throw MediaBridgeError.sourceNotSupported(asset);
    }
    relative = await options.cloud(asset, connection, now);
  } else if (asset.source === MediaSource.Upload) {
    relative = asset.localPath;
  } else {
    throw MediaBridgeError.sourceNotSupported(asset);
  }
  const storage = getStorage();
  if (relative === null || relative === '') {
    throw MediaBridgeError.sourceMissing(asset);
  }
  const info = await storage.stat(relative);
  if (info === null) {
    throw MediaBridgeError.sourceMissing(asset);
  }
  const mime = await detectMime(storage.absolutePath(relative));
  if (!isMetaMime(mime)) {
    throw MediaBridgeError.unsupportedMime(asset, mime);
  }
  const expiresAt = publicMediaExpiry(now);
  const token = signPayload(
    { u: asset.ulid, m: mime },
    { purpose: PUBLIC_MEDIA_PURPOSE, expiresAt },
  );
  return {
    url: `${getEnv().APP_URL}${PUBLIC_MEDIA_PATH}/${token}.${META_MIME_EXTENSIONS[mime]}`,
    expiresAt,
    mime,
  };
}

export type PublicMediaResolution =
  | { ok: true; relativePath: string; info: StoredFileInfo; mime: MetaMime; ulid: string }
  | { ok: false; status: 404 | 410 };

/**
 * Valida o token de `/m/<token>.<ext>` e acha o arquivo: assinatura,
 * propósito e formato (senão 404), vencimento (vencido → 410), extensão
 * **presente** e igual à do MIME assinado (a URL emitida sempre a leva, como
 * a cópia da ponte do Laravel; sem ela → 404), mídia não excluída e de cliente
 * ativo (arquivado ou excluído → 404, §30), de origem
 * `upload` com o original no disco ou da nuvem com o download da publicação em
 * `STORAGE_PATH/tmp` (senão 404). Roda sem usuário: contexto
 * de sistema.
 */
export async function resolvePublicMedia(
  raw: string,
  now: Date = new Date(),
): Promise<PublicMediaResolution> {
  const match = /^([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\.([a-z0-9]{2,4})$/.exec(raw);
  if (match === null) {
    return { ok: false, status: 404 };
  }
  const [, token = '', extension] = match;
  const verified = verifySignedPayload(token, {
    purpose: PUBLIC_MEDIA_PURPOSE,
    schema: tokenPayload,
    now,
  });
  if (!verified.ok) {
    return { ok: false, status: verified.reason === 'expired' ? 410 : 404 };
  }
  const { u: ulid, m: mime } = verified.payload;
  if (extension !== META_MIME_EXTENSIONS[mime]) {
    return { ok: false, status: 404 };
  }
  const [asset] = await getDb()
    .select({ source: mediaAssets.source, localPath: mediaAssets.localPath })
    .from(mediaAssets)
    // Cliente arquivado ou excluído: o link para de servir (arquivado não publica, INSTAGRAM-364;
    // excluído leva a mídia junto). ARQUITETURA §30.
    .innerJoin(clients, and(eq(clients.id, mediaAssets.clientId), isNull(clients.deletedAt)))
    .where(
      and(
        tenantScope(systemContext(), mediaAssets.clientId),
        eq(mediaAssets.ulid, ulid),
        isNull(mediaAssets.deletedAt),
      ),
    )
    .limit(1);
  if (asset === undefined) {
    return { ok: false, status: 404 };
  }
  // Upload: o original; nuvem: o download preparado para a publicação (seção 26).
  const relativePath =
    asset.source === MediaSource.Upload
      ? asset.localPath
      : asset.source === MediaSource.GoogleDrive || asset.source === MediaSource.OneDrive
        ? cloudPublishTempRelative(ulid)
        : null;
  if (relativePath === null) {
    return { ok: false, status: 404 };
  }
  const info = await getStorage().stat(relativePath);
  if (info === null) {
    return { ok: false, status: 404 };
  }
  return { ok: true, relativePath, info, mime, ulid };
}
