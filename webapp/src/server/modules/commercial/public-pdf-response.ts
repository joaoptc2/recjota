import 'server-only';
import {
  ConflictError,
  DomainError,
  GoneError,
  NotFoundError,
  RateLimitedError,
  ServiceUnavailableError,
} from '@/server/lib/errors';
import { contentDisposition, fileResponse } from '@/server/lib/file-response';
import { type StandalonePage, standaloneErrorResponse } from '@/server/lib/standalone-page';
import { getStorage } from '@/server/storage';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { QUOTE_SCREEN_MESSAGES, waitLabel } from '@/shared/rules/commercial/quote-screens';
import type { ContractPdfFile } from './contract-pdf';
import type { QuotePdfFile } from './pdf-job';

const FILE_HEADERS = Object.freeze({
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
});

/** O que fazer em cada recusa (o texto do que aconteceu vem do caso de uso). */
const TODO: Readonly<Record<StandalonePage['status'], string>> = Object.freeze({
  403: 'Volte ao orçamento pelo link que você recebeu.',
  404: 'Confira se o link chegou inteiro. Se continuar, peça um link novo à RecJota pelo WhatsApp.',
  409: 'Volte ao orçamento e tente baixar de novo daqui a alguns segundos.',
  410: 'Volte ao orçamento para ver a situação atual e o que fazer.',
  413: 'Volte ao orçamento.',
  429: 'Espere um pouco e tente de novo pelo orçamento.',
  503: 'Espere alguns minutos e tente de novo. Se continuar, fale com a RecJota pelo WhatsApp.',
});

function statusOf(error: unknown): StandalonePage['status'] | null {
  if (error instanceof RateLimitedError) return 429;
  if (error instanceof ServiceUnavailableError) return 503;
  if (error instanceof NotFoundError) return 404;
  if (error instanceof ConflictError) return 409;
  if (error instanceof GoneError) return 410;
  if (error instanceof DomainError && error.status === 403) return 403;
  return null;
}

/**
 * Resposta dos downloads pelo link público do orçamento (`/orcamento/<token>/pdf` e
 * `/comprovante`; ESPEC-FASES-2-4, G.6; passo C11a): o arquivo como anexo (`private, no-store`,
 * `nosniff`, `noindex`); na recusa, em vez de um corpo vazio (o navegador mostraria uma página em
 * branco), a página de erro própria com o que aconteceu (o texto do caso de uso: "O PDF ainda está
 * sendo gerado…", "Este orçamento venceu em…"), o que fazer e o botão de volta ao orçamento. Nada
 * técnico no corpo; o token só volta no endereço de quem já o tem.
 */
async function documentFileResponse(
  request: Request,
  resolve: () => Promise<QuotePdfFile | ContractPdfFile>,
  page: {
    back: { href: string; label: string };
    todo: Readonly<Record<StandalonePage['status'], string>>;
    notFoundTitle: string;
  },
): Promise<Response> {
  try {
    const file = await resolve();
    return fileResponse({
      storage: getStorage(),
      relativePath: file.relativePath,
      info: file.info,
      contentType: 'application/pdf',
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
    const message =
      error instanceof RateLimitedError
        ? QUOTE_SCREEN_MESSAGES.throttled(waitLabel(error.retryAfterSeconds))
        : (error as DomainError).message;
    const response = await standaloneErrorResponse({
      status,
      heading:
        status === 429
          ? QUOTE_SCREEN_MESSAGES.throttledTitle
          : status === 503
            ? QUOTE_SCREEN_MESSAGES.serviceDownTitle
            : status === 404
              ? page.notFoundTitle
              : 'Não foi possível baixar agora',
      message,
      todo: page.todo[status],
      action: status === 404 ? { href: '/', label: 'Ir para a página inicial' } : page.back,
    });
    if (error instanceof RateLimitedError) {
      response.headers.set('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterSeconds))));
    }
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  }
}

/** "Baixar PDF" pelo link do orçamento (passo C11a). */
export function publicQuoteFileResponse(
  request: Request,
  token: string,
  resolve: () => Promise<QuotePdfFile>,
): Promise<Response> {
  return documentFileResponse(request, resolve, {
    back: { href: COMMERCIAL_ROUTES.publicQuote(token), label: 'Voltar ao orçamento' },
    todo: TODO,
    notFoundTitle: QUOTE_SCREEN_MESSAGES.notFoundTitle,
  });
}

const CONTRACT_TODO: Readonly<Record<StandalonePage['status'], string>> = Object.freeze({
  403: 'Volte ao contrato pelo link que você recebeu.',
  404: 'Confira se o link chegou inteiro. Se continuar, peça um link novo à RecJota pelo WhatsApp.',
  409: 'Volte ao contrato e tente baixar de novo daqui a alguns segundos.',
  410: 'Volte ao contrato para ver a situação atual e o que fazer.',
  413: 'Volte ao contrato.',
  429: 'Espere um pouco e tente de novo pelo contrato.',
  503: 'Espere alguns minutos e tente de novo. Se continuar, fale com a RecJota pelo WhatsApp.',
});

/**
 * "Baixar PDF" pelo link do contrato (`/contrato/<token>/pdf`; passo C11b): o PDF enviado
 * enquanto falta assinar, o final depois de todos assinarem; as recusas viram a página própria com
 * "Voltar ao contrato".
 */
export function publicContractFileResponse(
  request: Request,
  token: string,
  resolve: () => Promise<ContractPdfFile>,
): Promise<Response> {
  return documentFileResponse(request, resolve, {
    back: { href: COMMERCIAL_ROUTES.publicContract(token), label: 'Voltar ao contrato' },
    todo: CONTRACT_TODO,
    notFoundTitle: 'Contrato não encontrado',
  });
}
