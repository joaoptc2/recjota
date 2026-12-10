import 'server-only';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { getSessionState } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, NotFoundError, ServiceUnavailableError } from '@/server/lib/errors';
import { standaloneErrorResponse } from '@/server/lib/standalone-page';
import { CLIENT_ROUTES, withPanelError } from '@/shared/panel-notices';
import { INSTAGRAM_CONNECTION_MESSAGES } from '@/shared/rules/integrations';
import { loginUrl, ROUTES } from '@/shared/routes';
import { startInstagramConnection } from './actions/start-connection';
import { clientReturnUrl } from './return-url';

/**
 * `GET /painel/integracoes/instagram/conectar/<cliente>[?conta=<ulid>]` ("Conectar
 * Instagram" / "Reconectar", INSTAGRAM-025 a INSTAGRAM-029, INSTAGRAM-164, INSTAGRAM-165):
 * route handler que só delega ao caso de uso e responde com um redirecionamento — para a tela
 * de autorização do Instagram, ou de volta ao cliente com o erro. Sem sessão vai para o login
 * (voltando aqui depois); usuário do cliente vai para o portal (o middleware `agency` do
 * Laravel). Negativa da policy → 403 e cliente/conta inexistente → 404, com a página de erro
 * própria do handler (o `forbidden()` num route handler devolve um 403 vazio). Não é uma
 * página porque o redirecionamento feito durante a renderização sai, no build de produção,
 * como `<meta http-equiv="refresh">` num 200 (o shell já foi enviado), e não como 3xx.
 */

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

export async function handleConnectStart(request: Request, clientUlid: string): Promise<Response> {
  const url = new URL(request.url);
  const session = await getSessionState();
  if (session.status === 'deactivated') {
    return redirect(loginUrl(null, 'desativada'));
  }
  if (session.status !== 'active') {
    return redirect(loginUrl(`${url.pathname}${url.search}`));
  }
  if (session.user.type !== 'agency') {
    return redirect(ROUTES.clientHome);
  }
  const ctx = await buildRequestContext(session.user);
  try {
    const result = await startInstagramConnection(
      ctx,
      { clientUlid, accountUlid: url.searchParams.get('conta') ?? undefined },
      { sessionId: session.session.id },
    );
    if (result.kind === 'redirect') {
      return redirect(result.url);
    }
    return redirect(
      await clientReturnUrl(
        session.user.id,
        result.clientUlid,
        'error',
        INSTAGRAM_CONNECTION_MESSAGES.notConfigured,
      ),
    );
  } catch (error) {
    if (error instanceof ForbiddenError) {
      const content = ERROR_CONTENT[403];
      return standaloneErrorResponse({
        status: 403,
        heading: content.title,
        message: content.happened,
        todo: content.whatToDo,
        action: { href: ROUTES.agencyHome, label: content.actionLabel },
      });
    }
    if (error instanceof NotFoundError) {
      const content = ERROR_CONTENT[404];
      return standaloneErrorResponse({
        status: 404,
        heading: content.title,
        message: error.message,
        todo: content.whatToDo,
        action: { href: '/painel/clientes', label: 'Ir para Clientes' },
      });
    }
    if (error instanceof ServiceUnavailableError) {
      return redirect(withPanelError(CLIENT_ROUTES.show(clientUlid), 'instagram-indisponivel'));
    }
    throw error;
  }
}
