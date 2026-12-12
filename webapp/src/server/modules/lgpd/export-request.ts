import 'server-only';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { getSessionState } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { DomainError, ForbiddenError, NotFoundError, RateLimitedError } from '@/server/lib/errors';
import { contentDisposition } from '@/server/lib/file-response';
import { logger } from '@/server/lib/logger';
import { assertSameOrigin } from '@/server/lib/request-guards';
import { standaloneErrorResponse } from '@/server/lib/standalone-page';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { loginUrl, ROUTES } from '@/shared/routes';
import { LGPD_MESSAGES } from '@/shared/rules/lgpd';
import { startClientExport } from './export';

/**
 * `POST /painel/clientes/<ulid>/exportar-dados` (a rota `clients.export` do Laravel): o route
 * handler só delega para cá (ARQUITETURA §30).
 *
 * - Só da própria origem (CSRF dos route handlers que usam o cookie, `assertSameOrigin`).
 * - Sem sessão → 401; usuário do cliente → 403 (o portal não tem exportação, nada técnico).
 * - O botão da página pede com `fetch` (`Accept: application/json`) e recebe a recusa em JSON
 *   (`{message}`) para mostrar junto do botão; o envio sem JavaScript recebe a página de erro que
 *   diz o que fazer, com o link de volta ao cliente (no Laravel, o 500 genérico, CLIENTES-097).
 * - Sucesso: `application/zip` em partes, anexo `dados-{slug}-{AAAAMMDD-HHMMSS}.zip` (RFC 6266),
 *   `Cache-Control: no-store` (como o Laravel), `nosniff`.
 */

function wantsJson(request: Request): boolean {
  return (request.headers.get('accept') ?? '').includes('application/json');
}

async function failure(
  request: Request,
  status: 401 | 403 | 404 | 429 | 503,
  message: string,
  back: { href: string; label: string },
  extra: Record<string, string> = {},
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
  const content = ERROR_CONTENT[pageStatus];
  return standaloneErrorResponse({
    status: pageStatus,
    heading: content.title,
    message,
    todo: content.whatToDo,
    action: back,
  });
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
  try {
    const { filename, stream } = await startClientExport(ctx, clientUlid, { logger });
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': contentDisposition('attachment', filename),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return failure(request, 403, ERROR_CONTENT[403].happened, back);
    }
    if (error instanceof NotFoundError) {
      return failure(request, 404, error.message, {
        href: CLIENT_ROUTES.list,
        label: 'Ir para Clientes',
      });
    }
    if (error instanceof RateLimitedError) {
      return failure(request, 429, error.message, back, {
        'Retry-After': String(error.retryAfterSeconds),
      });
    }
    if (error instanceof DomainError && error.status === 429) {
      return failure(request, 429, error.message, back, { 'Retry-After': '60' });
    }
    logger.error({ err: error }, 'Exportação LGPD: não foi possível começar');
    return failure(request, 503, LGPD_MESSAGES.exportUnavailable, back);
  }
}
