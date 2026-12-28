import { clientIpFromHeaders } from '@/server/auth/request-meta';
import { PayloadTooLargeError } from '@/server/lib/errors';
import { instagramEnabled, instagramRouteDisabled } from '@/server/lib/features';
import { readBodyWithLimit } from '@/server/lib/request-body';
import {
  receiveInstagramWebhook,
  verifyInstagramWebhook,
  WEBHOOK_MAX_BYTES,
  WEBHOOK_RESPONSES,
  type WebhookResponse,
} from '@/server/modules/instagram/webhook';

/**
 * Webhook do Instagram (`/webhooks/instagram` no Laravel; recadastrar
 * `/api/webhooks/instagram` na Meta). Público, sem sessão e sem CSRF: a assinatura HMAC
 * substitui o token (seção 24). Só delega; respostas `text/plain` fixas. Com a publicação
 * automática desligada, 404 nos dois métodos, sem ler o corpo (§34).
 */

function text({ status, body }: WebhookResponse): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=UTF-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function GET(request: Request) {
  if (!instagramEnabled()) {
    return instagramRouteDisabled('webhook');
  }
  const params = new URL(request.url).searchParams;
  return text(await verifyInstagramWebhook(params, clientIpFromHeaders(request.headers)));
}

export async function POST(request: Request) {
  if (!instagramEnabled()) {
    return instagramRouteDisabled('webhook');
  }
  let body: Uint8Array;
  try {
    body = await readBodyWithLimit(request, WEBHOOK_MAX_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return text({ status: 413, body: WEBHOOK_RESPONSES.invalidBody });
    }
    throw error;
  }
  return text(
    await receiveInstagramWebhook(
      body,
      request.headers.get('x-hub-signature-256'),
      clientIpFromHeaders(request.headers),
    ),
  );
}
