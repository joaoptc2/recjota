import 'server-only';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { getSessionState } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, NotFoundError, ServiceUnavailableError } from '@/server/lib/errors';
import { createLogger } from '@/server/lib/logger';
import { standaloneErrorResponse } from '@/server/lib/standalone-page';
import { loginUrl, ROUTES } from '@/shared/routes';
import { INSTAGRAM_CONNECTION_MESSAGES } from '@/shared/rules/integrations';
import { completeInstagramConnection } from './actions/complete-connection';
import { clientReturnUrl } from './return-url';

/**
 * `GET /api/oauth/instagram/callback` (`oauth.instagram.callback`, INSTAGRAM-025,
 * INSTAGRAM-030 a INSTAGRAM-035, INSTAGRAM-381): só delega ao caso de uso. Exige sessão de
 * usuário da agência (o grupo `auth` + `agency` do Laravel): sem sessão vai para o login (sem
 * levar o `code` na URL do login); usuário do cliente vai para o portal. O `state` inválido
 * responde 403 com a orientação; o resto volta à página do cliente com o aviso.
 */

const log = createLogger({ module: 'instagram', route: 'oauth-callback' });

function redirect(location: string): Response {
  return new Response(null, {
    status: 303,
    headers: { Location: location, 'Cache-Control': 'no-store' },
  });
}

/** Só a agência chega aqui: o 403 da equipe (ESPEC-FASE-5, P-D19, papel e módulos). */
const FORBIDDEN_PAGE = {
  status: 403,
  heading: ERROR_CONTENT[403].title,
  todo: ERROR_CONTENT[403].whatToDo,
  action: { href: ROUTES.agencyHome, label: ERROR_CONTENT[403].actionLabel },
} as const;

export async function handleInstagramCallback(request: Request): Promise<Response> {
  const state = await getSessionState();
  if (state.status === 'deactivated') {
    return redirect(loginUrl(null, 'desativada'));
  }
  if (state.status !== 'active') {
    return redirect(ROUTES.login);
  }
  if (state.user.type !== 'agency') {
    return redirect(ROUTES.clientHome);
  }
  const query = new URL(request.url).searchParams;
  const ctx = await buildRequestContext(state.user);
  try {
    const result = await completeInstagramConnection(
      ctx,
      {
        state: query.get('state'),
        code: query.get('code'),
        error: query.get('error'),
        errorDescription: query.get('error_description'),
      },
      { sessionId: state.session.id },
    );
    if (result.kind === 'invalid-state') {
      return standaloneErrorResponse({
        ...FORBIDDEN_PAGE,
        heading: 'Autorização do Instagram recusada',
        message: INSTAGRAM_CONNECTION_MESSAGES.invalidState,
        todo: 'Nada foi conectado. Abra a página do cliente e clique em "Conectar Instagram" para começar de novo; a autorização vale por 15 minutos e só neste navegador.',
        action: { href: '/painel/clientes', label: 'Ir para Clientes' },
      });
    }
    return redirect(
      await clientReturnUrl(state.user.id, result.clientUlid, result.tone, result.message),
    );
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return standaloneErrorResponse({
        ...FORBIDDEN_PAGE,
        message:
          'A sua conta não tem permissão para conectar o Instagram deste cliente, ou o cliente pertence a outra carteira.',
      });
    }
    if (error instanceof NotFoundError) {
      return standaloneErrorResponse({
        status: 404,
        heading: 'Cliente não encontrado',
        message: error.message,
        todo: 'Confira a lista de clientes e conecte o Instagram pela página do cliente certo.',
        action: { href: '/painel/clientes', label: 'Ir para Clientes' },
      });
    }
    if (error instanceof ServiceUnavailableError) {
      return standaloneErrorResponse({
        status: 503,
        heading: 'Serviço indisponível',
        message: error.message,
        todo: 'Volte à página do cliente e clique em "Conectar Instagram" de novo daqui a pouco.',
        action: { href: '/painel/clientes', label: 'Ir para Clientes' },
      });
    }
    log.error({ err: error }, 'Erro inesperado no retorno do OAuth do Instagram');
    throw error;
  }
}
