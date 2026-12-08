import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/server/db/client';
import { approvalLinks, clients, mediaAssets } from '@/server/db/schema';
import { signPayload, verifySignedPayload } from '@/server/lib/signed-url';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import { APPROVAL_ROUTES } from '@/shared/approvals-view';
import { isImageMime } from '@/shared/rules/media';

/**
 * Mídia e logo da tela do link mágico, para quem **não tem sessão**. No
 * Laravel as imagens e o logo apontavam para rotas que exigem login e não
 * carregavam para o visitante (APROVACAO-105, APROVACAO-210, MIDIA-270);
 * aqui (Adaptações para a VPS, item 9) a tela recebe URLs
 * `/aprovar/midia/<assinatura>` de curta duração (2 h), assinadas com HMAC
 * (propósito próprio) e presas ao link: a rota confere a assinatura, o
 * vencimento, que o link ainda vale (não revogado nem vencido) e que a mídia
 * é do cliente do link. Só miniatura e preview (nunca o original, que pode
 * ter 100 MB). O caminho começa com `/aprovar/`, que o log do Caddy apaga
 * (ARQUITETURA, seção 12).
 */

export const APPROVAL_MEDIA_PURPOSE = 'approval-media';
const TTL_SECONDS = 2 * 60 * 60;

const payloadSchema = z.union([
  z.object({
    k: z.literal('m'),
    l: z.number().int().positive(),
    a: z.string(),
    v: z.enum(['p', 't']),
  }),
  z.object({ k: z.literal('logo'), l: z.number().int().positive() }),
]);
type Payload = z.infer<typeof payloadSchema>;

function sign(payload: Payload, now: Date): string {
  return APPROVAL_ROUTES.media(
    signPayload(payload, { purpose: APPROVAL_MEDIA_PURPOSE, expiresInSeconds: TTL_SECONDS, now }),
  );
}

/** URL da miniatura (`t`) ou do preview (`p`) de uma mídia, para a tela do link. */
export function approvalMediaUrl(
  linkId: number,
  assetUlid: string,
  variant: 'preview' | 'miniatura',
  now: Date,
): string {
  return sign({ k: 'm', l: linkId, a: assetUlid, v: variant === 'preview' ? 'p' : 't' }, now);
}

/** URL do logo do cliente do link. */
export function approvalLogoUrl(linkId: number, now: Date): string {
  return sign({ k: 'logo', l: linkId }, now);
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
      revokedAt: approvalLinks.revokedAt,
      expiresAt: approvalLinks.expiresAt,
    })
    .from(approvalLinks)
    .where(eq(approvalLinks.id, payload.l))
    .limit(1);
  if (link === undefined || link.revokedAt !== null) {
    return { ok: false, status: 404 };
  }
  if (link.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, status: 410 };
  }

  let relativePath: string | null;
  let contentType: string;
  if (payload.k === 'logo') {
    const [client] = await db
      .select({ logoPath: clients.logoPath })
      .from(clients)
      .where(eq(clients.id, link.clientId))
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
