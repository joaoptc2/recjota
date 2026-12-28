import 'server-only';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { getSessionState } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { getEnv } from '@/server/lib/env';
import {
  DomainError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  RateLimitedError,
} from '@/server/lib/errors';
import { contentDisposition } from '@/server/lib/file-response';
import { logger } from '@/server/lib/logger';
import { readBodyWithLimit } from '@/server/lib/request-body';
import { assertSameOrigin } from '@/server/lib/request-guards';
import { standaloneErrorResponse } from '@/server/lib/standalone-page';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { loginUrl, ROUTES } from '@/shared/routes';
import {
  EXPORT_FORM_MAX_BYTES,
  EXPORT_NONCE_FIELD,
  EXPORT_NONCE_PATTERN,
  EXPORT_PRECHECK_HEADER,
  exportStartedCookieName,
  LGPD_MESSAGES,
} from '@/shared/rules/lgpd';
import { EXPORT_NEEDS_ALL_MODULES, precheckClientExport, startClientExport } from './export';

/**
 * `POST /painel/clientes/<ulid>/exportar-dados` (a rota `clients.export` do Laravel): o route
 * handler só delega para cá (ARQUITETURA §30).
 *
 * - Só da própria origem (CSRF dos route handlers que usam o cookie, `assertSameOrigin`).
 * - Sem sessão → 401; usuário do cliente → 403 (o portal não tem exportação, nada técnico).
 * - Pré-checagem do botão (com o cabeçalho `EXPORT_PRECHECK_HEADER`, Fase E): as mesmas recusas,
 *   em JSON (`{message}`) para mostrar junto do botão, sem consumir nada; passou → 204. Aí a página
 *   envia o formulário de verdade e o navegador baixa o .zip em stream (download nativo, sem
 *   passar pela memória da página).
 * - O envio do formulário (com ou sem JavaScript) recebe, na recusa, a página de erro que diz o
 *   que fazer, com o link de volta ao cliente (no Laravel, o 500 genérico, CLIENTES-097); a do
 *   limite (429) diz o que fazer com o tempo de espera da própria mensagem, não o do 429 genérico.
 * - O corpo só é lido **depois** da autorização (as mesmas recusas da pré-checagem, sem consumir
 *   nada) e com teto de `EXPORT_FORM_MAX_BYTES` (o formulário só manda o valor da página):
 *   `Content-Length` maior, ou um envio em partes que passa do teto, recebe 413 sem que o resto
 *   seja lido ou guardado (Fase E, §30).
 * - Sucesso: `application/zip` em partes, anexo `dados-{slug}-{AAAAMMDD-HHMMSS}.zip` (RFC 6266),
 *   `Cache-Control: no-store` (como o Laravel), `nosniff`; com o valor aleatório da página
 *   (`EXPORT_NONCE_FIELD`), o cookie curto com esse valor no nome (`exportStartedCookieName`, um
 *   por envio) avisa a página de que o download começou (sem segredo nenhum: só o que ela mesma
 *   mandou).
 */

function wantsJson(request: Request): boolean {
  return (request.headers.get('accept') ?? '').includes('application/json');
}

/** Título e "O que fazer" da página de erro, quando não são os do código HTTP. */
interface FailurePage {
  heading: string;
  todo: string;
}

async function failure(
  request: Request,
  status: 401 | 403 | 404 | 413 | 429 | 503,
  message: string,
  back: { href: string; label: string },
  extra: Record<string, string> = {},
  page?: FailurePage,
): Promise<Response> {
  if (wantsJson(request)) {
    return Response.json(
      { message },
      {
        status,
        headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra },
      },
    );
  }
  const pageStatus = status === 401 ? 403 : status;
  const content: FailurePage =
    page ??
    (pageStatus === 413
      ? EXPORT_TOO_LARGE_PAGE
      : { heading: ERROR_CONTENT[pageStatus].title, todo: ERROR_CONTENT[pageStatus].whatToDo });
  return standaloneErrorResponse({ status: pageStatus, message, action: back, ...content });
}

/** Página do 429 da exportação: o "O que fazer" segue o tempo de espera da mensagem. */
const EXPORT_LIMIT_PAGE: FailurePage = {
  heading: ERROR_CONTENT[429].title,
  todo: LGPD_MESSAGES.exportWaitTodo,
};

/** Página do 503 (banco ou fila sem resposta): texto próprio, sem a página de manutenção. */
const EXPORT_UNAVAILABLE_PAGE: FailurePage = {
  heading: LGPD_MESSAGES.exportUnavailableTitle,
  todo: LGPD_MESSAGES.exportUnavailableTodo,
};

/** Página do 413 (corpo maior do que o formulário manda). */
const EXPORT_TOO_LARGE_PAGE: FailurePage = {
  heading: 'Pedido de exportação inválido',
  todo: LGPD_MESSAGES.exportTooLargeTodo,
};

/**
 * O valor aleatório da página no formulário (só o formato conhecido; qualquer outro é ignorado).
 * Lido com teto (`readBodyWithLimit`): passou dele, `PayloadTooLargeError` (413), sem ler o resto.
 */
async function downloadNonce(request: Request): Promise<string | null> {
  const type = request.headers.get('content-type') ?? '';
  if (
    !type.includes('application/x-www-form-urlencoded') &&
    !type.includes('multipart/form-data')
  ) {
    await request.body?.cancel().catch(() => undefined);
    return null;
  }
  const body = await readBodyWithLimit(request, EXPORT_FORM_MAX_BYTES);
  try {
    const value = (
      await new Response(body as BodyInit, { headers: { 'content-type': type } }).formData()
    ).get(EXPORT_NONCE_FIELD);
    return typeof value === 'string' && EXPORT_NONCE_PATTERN.test(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Cookie curto que diz à página que o download começou: o nome leva o valor que ela mesma mandou
 * (`exportStartedCookieName`), um por envio, para duas abas exportando juntas não apagarem o
 * aviso uma da outra.
 */
function startedCookie(nonce: string): string {
  const secure = getEnv().NODE_ENV === 'production' ? '; Secure' : '';
  return `${exportStartedCookieName(nonce)}=1; Path=/; Max-Age=120; SameSite=Lax${secure}`;
}

export async function handleClientExport(request: Request, clientUlid: string): Promise<Response> {
  const back = { href: CLIENT_ROUTES.show(clientUlid), label: 'Voltar ao cliente' };
  try {
    assertSameOrigin(request);
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return failure(request, 403, error.message, back);
    }
    throw error;
  }
  const session = await getSessionState();
  if (session.status !== 'active') {
    if (wantsJson(request)) {
      return failure(request, 401, 'Sua sessão terminou. Entre de novo e exporte outra vez.', back);
    }
    const location =
      session.status === 'deactivated'
        ? loginUrl(null, 'desativada')
        : loginUrl(CLIENT_ROUTES.show(clientUlid));
    return new Response(null, {
      status: 303,
      headers: { Location: location, 'Cache-Control': 'no-store' },
    });
  }
  if (session.user.type !== 'agency') {
    return failure(request, 403, ERROR_CONTENT[403].happened, {
      href: ROUTES.clientHome,
      label: ERROR_CONTENT[403].actionLabel,
    });
  }
  const ctx = await buildRequestContext(session.user);
  const precheck = request.headers.get(EXPORT_PRECHECK_HEADER) === '1';
  try {
    // Autoriza (sessão, permissão, cliente, vaga e limite, sem consumir nada) **antes** de ler o
    // corpo: quem não pode exportar recebe a recusa sem que o servidor leia o que mandou.
    await precheckClientExport(ctx, clientUlid);
    if (precheck) {
      await request.body?.cancel().catch(() => undefined);
      return new Response(null, {
        status: 204,
        headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
      });
    }
    const nonce = await downloadNonce(request);
    const { filename, stream } = await startClientExport(ctx, clientUlid, { logger });
    const headers = new Headers({
      'Content-Type': 'application/zip',
      'Content-Disposition': contentDisposition('attachment', filename),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (nonce !== null) {
      headers.append('Set-Cookie', startedCookie(nonce));
    }
    return new Response(stream, { status: 200, headers });
  } catch (error) {
    // Nada mais do corpo é lido depois da recusa (quem não pode exportar, o 413, o limite).
    await request.body?.cancel().catch(() => undefined);
    if (error instanceof PayloadTooLargeError) {
      return failure(request, 413, LGPD_MESSAGES.exportTooLarge, back);
    }
    if (error instanceof ForbiddenError) {
      return failure(
        request,
        403,
        error.code === EXPORT_NEEDS_ALL_MODULES ? error.message : ERROR_CONTENT[403].happened,
        back,
      );
    }
    if (error instanceof NotFoundError) {
      return failure(request, 404, error.message, {
        href: CLIENT_ROUTES.list,
        label: 'Ir para Clientes',
      });
    }
    if (error instanceof RateLimitedError) {
      return failure(
        request,
        429,
        error.message,
        back,
        { 'Retry-After': String(error.retryAfterSeconds) },
        EXPORT_LIMIT_PAGE,
      );
    }
    if (error instanceof DomainError && error.status === 429) {
      return failure(request, 429, error.message, back, { 'Retry-After': '60' }, EXPORT_LIMIT_PAGE);
    }
    logger.error({ err: error }, 'Exportação LGPD: não foi possível começar');
    return failure(
      request,
      503,
      LGPD_MESSAGES.exportUnavailable,
      back,
      {},
      EXPORT_UNAVAILABLE_PAGE,
    );
  }
}
