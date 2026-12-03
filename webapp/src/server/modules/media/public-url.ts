import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { cloudConnections, mediaAssets } from '@/server/db/schema';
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
 */
export class MediaBridgeError extends DomainError {
  readonly permanent = true;

  constructor(message: string, code: string) {
    super(message, { code, status: 422 });
    this.name = 'MediaBridgeError';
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

/**
 * Confere a mídia e emite a URL pública para a Meta (equivale ao
 * `PublicMediaBridge::publish` + leitor de origem, MIDIA-107, MIDIA-108,
 * MIDIA-110, MIDIA-113). Origem `upload`: o original precisa existir no
 * disco; origem da nuvem: a conexão precisa existir e estar saudável (o
 * download para publicar chega com a integração da Fase C); `url`: não
 * publica.
 */
export async function issuePublicMediaUrl(
  asset: MediaAssetRow,
  options: { now?: Date; db?: DbOrTx } = {},
): Promise<PublicMediaUrl> {
  const db = options.db ?? getDb();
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
    // Fase C: download do Drive/OneDrive para STORAGE_PATH/tmp e entrega dali.
    throw MediaBridgeError.sourceNotSupported(asset);
  }
  if (asset.source !== MediaSource.Upload) {
    throw MediaBridgeError.sourceNotSupported(asset);
  }
  const storage = getStorage();
  if (asset.localPath === null || asset.localPath === '') {
    throw MediaBridgeError.sourceMissing(asset);
  }
  const info = await storage.stat(asset.localPath);
  if (info === null) {
    throw MediaBridgeError.sourceMissing(asset);
  }
  const mime = await detectMime(storage.absolutePath(asset.localPath));
  if (!isMetaMime(mime)) {
    throw MediaBridgeError.unsupportedMime(asset, mime);
  }
  const expiresAt = publicMediaExpiry(options.now);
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
 * a cópia da ponte do Laravel; sem ela → 404), mídia não excluída, de origem
 * `upload`, com o original no disco (senão 404). Roda sem usuário: contexto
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
    .where(
      and(
        tenantScope(systemContext(), mediaAssets.clientId),
        eq(mediaAssets.ulid, ulid),
        isNull(mediaAssets.deletedAt),
      ),
    )
    .limit(1);
  if (asset === undefined || asset.source !== MediaSource.Upload || asset.localPath === null) {
    return { ok: false, status: 404 };
  }
  const info = await getStorage().stat(asset.localPath);
  if (info === null) {
    return { ok: false, status: 404 };
  }
  return { ok: true, relativePath: asset.localPath, info, mime, ulid };
}
