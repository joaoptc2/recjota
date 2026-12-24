import 'server-only';
import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import {
  DomainError,
  NotFoundError,
  RateLimitedError,
  ServiceUnavailableError,
} from '@/server/lib/errors';
import { contentDisposition, fileResponse } from '@/server/lib/file-response';
import { type StandalonePage, standaloneErrorResponse } from '@/server/lib/standalone-page';
import { getStorage } from '@/server/storage';
import { PAYMENT_SCREEN_TEXT as T } from '@/shared/finance-payment-screens';
import { FINANCE_ROUTES } from '@/shared/finance-view';
import { resolveChargeLinkFile } from './charge-public';
import type { FinanceFileDelivery } from './files';
import { deliverPortalPaymentFile } from './payment-pages';

/**
 * Downloads das telas de pagamento do cliente (ESPEC-FASES-2-4, H.7 e H.9; passo F4-12): o boleto,
 * o comprovante e a nota pelo link (`/pagar/<token>/arquivo/<fileUlid>`) e pelo portal
 * (`/portal/pagamentos/<ulid>/arquivo/<fileUlid>`). Sempre como anexo, `private, no-store`,
 * `nosniff` e `noindex` (dado financeiro). Na recusa, em vez de um corpo vazio (o navegador
 * mostraria uma página em branco), a página de erro própria com o que aconteceu, o que fazer e o
 * botão de volta à cobrança. Nada técnico no corpo.
 */

const FILE_HEADERS = Object.freeze({
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
});

const LINK_TODO: Readonly<Record<StandalonePage['status'], string>> = Object.freeze({
  403: 'Volte à cobrança pelo link que você recebeu.',
  404: 'Volte à cobrança e tente de novo. Se continuar, peça o arquivo à RecJota pelo WhatsApp.',
  409: 'Volte à cobrança e tente de novo daqui a alguns segundos.',
  410: 'Volte à cobrança para ver a situação atual e o que fazer.',
  413: 'Volte à cobrança.',
  429: 'Espere um pouco e tente de novo pela cobrança.',
  503: 'Espere alguns minutos e tente de novo. Se continuar, fale com a RecJota pelo WhatsApp.',
});

const PORTAL_TODO: Readonly<Record<StandalonePage['status'], string>> = Object.freeze({
  ...LINK_TODO,
  403: 'Veja em Pagamentos as cobranças da RecJota para você.',
  404: 'Volte a Pagamentos e tente de novo. Se continuar, fale com a RecJota.',
});

function statusOf(error: unknown): StandalonePage['status'] | null {
  if (error instanceof RateLimitedError) return 429;
  if (error instanceof ServiceUnavailableError) return 503;
  if (error instanceof NotFoundError) return 404;
  if (error instanceof DomainError && error.status === 403) return 403;
  return null;
}

async function deliver(
  request: Request,
  resolve: () => Promise<FinanceFileDelivery>,
  page: {
    back: { href: string; label: string };
    todo: Readonly<Record<StandalonePage['status'], string>>;
  },
): Promise<Response> {
  try {
    const file = await resolve();
    return fileResponse({
      storage: getStorage(),
      relativePath: file.relativePath,
      info: file.info,
      contentType: file.contentType,
      method: request.method,
      rangeHeader: request.headers.get('range'),
      headers: {
        ...FILE_HEADERS,
        'Content-Disposition': contentDisposition('attachment', file.filename),
      },
    });
  } catch (error) {
    const status = statusOf(error);
    if (status === null) {
      throw error;
    }
    const response = await standaloneErrorResponse({
      status,
      heading:
        status === 429
          ? T.stateTitles.rate_limited
          : status === 503
            ? T.serviceDownTitle
            : 'Não foi possível baixar agora',
      message: (error as DomainError).message,
      todo: page.todo[status],
      action: page.back,
    });
    if (error instanceof RateLimitedError) {
      response.headers.set('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterSeconds))));
    }
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  }
}

/** Arquivo pelo link de cobrança (sem conta): o link precisa valer e o arquivo, ser visível. */
export function chargeLinkFileResponse(
  request: Request,
  token: string,
  fileUlid: string,
): Promise<Response> {
  return deliver(request, () => resolveChargeLinkFile(token, fileUlid), {
    back: { href: FINANCE_ROUTES.pay(token), label: 'Voltar à cobrança' },
    todo: LINK_TODO,
  });
}

/**
 * Arquivo pelo portal (client_admin): sem sessão → 401 (o proxy e o login cuidam da volta); título
 * fora do alcance ou arquivo não marcado "Mostrar ao cliente" → 403 pela policy (acesso direto por
 * ULID); arquivo de outro título ou sumido do disco → 404. Sempre com a página própria.
 */
export async function portalPaymentFileResponse(
  request: Request,
  entryUlid: string,
  fileUlid: string,
): Promise<Response> {
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, { status: 401, headers: FILE_HEADERS });
  }
  const ctx = await buildRequestContext(user);
  return deliver(request, () => deliverPortalPaymentFile(ctx, entryUlid, fileUlid), {
    back: { href: FINANCE_ROUTES.portalList(), label: T.portalBack },
    todo: PORTAL_TODO,
  });
}
