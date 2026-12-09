import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/server/db/client';
import { approvalLinks, clients, mediaAssets, postMedia, posts } from '@/server/db/schema';
import { signPayload, verifySignedPayload } from '@/server/lib/signed-url';
import { isUlid } from '@/server/lib/ulid';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import { APPROVAL_ROUTES } from '@/shared/approvals-view';
import { PostStatus } from '@/shared/enums';
import { isImageMime } from '@/shared/rules/media';

/**
 * Mídia e logo da tela do link mágico, para quem **não tem sessão**. No
 * Laravel as imagens e o logo apontavam para rotas que exigem login e não
 * carregavam para o visitante (APROVACAO-105, APROVACAO-210, MIDIA-270);
 * aqui (Adaptações para a VPS, item 9) a tela recebe URLs
 * `/aprovar/midia/<assinatura>` de curta duração (2 h), assinadas com HMAC
 * (propósito próprio) e presas ao link **pelo ULID** (o corpo da assinatura é
 * JSON em base64url, que qualquer um lê: o id inteiro do link revelaria o
 * contador de links de todos os clientes). Só miniatura e preview (nunca o
 * original, que pode ter 100 MB). O caminho começa com `/aprovar/`, que o
 * log do Caddy apaga (ARQUITETURA, seção 12).
 *
 * A mídia confere, a cada pedido, que o link ainda vale (revogado → 404,
 * vencido → 410), que o cliente do link não foi arquivado (→ 404, a mesma
 * resposta da logo e da tela do link), que a mídia é desse cliente e, no
 * link de um post, que o post existe e continua na versão do link (editado
 * em "Aguardando cliente", o que não revoga o link, ou excluído → 410): a
 * URL já entregue não serve a mídia de uma versão que morreu. No link de
 * lote, a mídia tem de ser de um post do cliente que **ainda aguarda o
 * cliente** (a tela do lote só mostra esses; decidido, retirado pela equipe
 * ou excluído → 410). A logo só confere o link e o cliente (não arquivado):
 * ela aparece também na tela "Link indisponível".
 */

export const APPROVAL_MEDIA_PURPOSE = 'approval-media';
const TTL_SECONDS = 2 * 60 * 60;

const linkRef = z.string().refine(isUlid);

const payloadSchema = z.union([
  z.object({
    k: z.literal('m'),
    l: linkRef,
    a: z.string(),
    v: z.enum(['p', 't']),
  }),
  z.object({ k: z.literal('logo'), l: linkRef }),
]);
type Payload = z.infer<typeof payloadSchema>;

function sign(payload: Payload, now: Date): string {
  return APPROVAL_ROUTES.media(
    signPayload(payload, { purpose: APPROVAL_MEDIA_PURPOSE, expiresInSeconds: TTL_SECONDS, now }),
  );
}

/** URL da miniatura (`t`) ou do preview (`p`) de uma mídia, para a tela do link. */
export function approvalMediaUrl(
  linkUlid: string,
  assetUlid: string,
  variant: 'preview' | 'miniatura',
  now: Date,
): string {
  return sign({ k: 'm', l: linkUlid, a: assetUlid, v: variant === 'preview' ? 'p' : 't' }, now);
}

/** URL do logo do cliente do link. */
export function approvalLogoUrl(linkUlid: string, now: Date): string {
  return sign({ k: 'logo', l: linkUlid }, now);
}

export type ApprovalMediaResolution =
  | { ok: true; relativePath: string; info: StoredFileInfo; contentType: string }
  | { ok: false; status: 404 | 410 };

/** Confere a URL assinada e devolve o arquivo (rota `/aprovar/midia/[token]`). */
export async function resolveApprovalMedia(
  token: string,
  now: Date = new Date(),
): Promise<ApprovalMediaResolution> {
  const verified = verifySignedPayload(token, {
    purpose: APPROVAL_MEDIA_PURPOSE,
    schema: payloadSchema,
    now,
  });
  if (!verified.ok) {
    return { ok: false, status: verified.reason === 'expired' ? 410 : 404 };
  }
  const payload = verified.payload;
  const db = getDb();
  const [link] = await db
    .select({
      clientId: approvalLinks.clientId,
      postId: approvalLinks.postId,
      boundVersion: approvalLinks.boundVersion,
      revokedAt: approvalLinks.revokedAt,
      expiresAt: approvalLinks.expiresAt,
    })
    .from(approvalLinks)
    .where(eq(approvalLinks.ulid, payload.l))
    .limit(1);
  if (link === undefined) {
    return { ok: false, status: 404 };
  }
  if (payload.k === 'm') {
    if (link.revokedAt !== null) {
      return { ok: false, status: 404 };
    }
    if (link.expiresAt.getTime() <= now.getTime()) {
      return { ok: false, status: 410 };
    }
    const [client] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.id, link.clientId), isNull(clients.deletedAt)))
      .limit(1);
    if (client === undefined) {
      return { ok: false, status: 404 };
    }
    if (link.postId === null) {
      // Lote: só a mídia de um post do cliente que ainda aguarda a decisão dele.
      const [awaiting] = await db
        .select({ id: posts.id })
        .from(postMedia)
        .innerJoin(posts, eq(posts.id, postMedia.postId))
        .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
        .where(
          and(
            eq(mediaAssets.ulid, payload.a),
            eq(posts.clientId, link.clientId),
            eq(posts.status, PostStatus.AwaitingClient),
            isNull(posts.deletedAt),
          ),
        )
        .limit(1);
      if (awaiting === undefined) {
        return { ok: false, status: 410 };
      }
    } else {
      const [post] = await db
        .select({ version: posts.currentVersion, deletedAt: posts.deletedAt })
        .from(posts)
        .where(eq(posts.id, link.postId))
        .limit(1);
      if (post === undefined || post.deletedAt !== null || post.version !== link.boundVersion) {
        return { ok: false, status: 410 };
      }
    }
  }

  let relativePath: string | null;
  let contentType: string;
  if (payload.k === 'logo') {
    const [client] = await db
      .select({ logoPath: clients.logoPath })
      .from(clients)
      .where(and(eq(clients.id, link.clientId), isNull(clients.deletedAt)))
      .limit(1);
    relativePath = client?.logoPath ? client.logoPath : null;
    contentType = 'image/webp';
  } else {
    const [asset] = await db
      .select()
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.ulid, payload.a),
          eq(mediaAssets.clientId, link.clientId),
          isNull(mediaAssets.deletedAt),
        ),
      )
      .limit(1);
    if (asset === undefined) {
      return { ok: false, status: 404 };
    }
    const derived = payload.v === 't' ? asset.localThumbPath : asset.localPreviewPath;
    if (derived !== null) {
      relativePath = derived;
      contentType = 'image/webp';
    } else {
      // Sem derivado: o original só se for imagem (como a entrega autenticada, MIDIA-105).
      relativePath = isImageMime(asset.mimeType) ? asset.localPath : null;
      contentType = asset.mimeType ?? 'application/octet-stream';
    }
  }
  if (relativePath === null) {
    return { ok: false, status: 404 };
  }
  const info = await getStorage().stat(relativePath);
  if (info === null) {
    return { ok: false, status: 404 };
  }
  return { ok: true, relativePath, info, contentType };
}
