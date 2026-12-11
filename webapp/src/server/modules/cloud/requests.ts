import 'server-only';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { getSessionState } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, NotFoundError, ServiceUnavailableError } from '@/server/lib/errors';
import { FLASH_PARAM, putFlash } from '@/server/lib/flash';
import { createLogger } from '@/server/lib/logger';
import { standaloneErrorResponse } from '@/server/lib/standalone-page';
import { CloudProvider } from '@/shared/enums/cloud-provider';
import { CLIENT_ROUTES, withPanelError, withPanelNotice } from '@/shared/panel-notices';
import { loginUrl, ROUTES } from '@/shared/routes';
import { CLOUD_MESSAGES } from '@/shared/rules/cloud';
import { completeCloudConnection, startCloudConnection } from './actions/oauth';
import { issuePickerToken } from './picker-token';

/**
 * O que os route handlers da nuvem chamam (só delegam aos casos de uso; ARQUITETURA, seção
 * 26): o início da conexão (`GET /painel/integracoes/nuvem/<provedor>/conectar/<cliente>`), o
 * retorno do OAuth (`GET /api/oauth/{google|microsoft}/callback`) e o token do Google Picker
 * (`GET /api/nuvem/<conexão>/token`). Exigem sessão de usuário da agência (o grupo `auth` +
 * `agency` do Laravel): sem sessão vai para o login; usuário do cliente vai para o portal.
 */

const log = createLogger({ module: 'cloud', route: 'oauth' });

function redirect(location: string, status = 302): Response {
  return new Response(null, {
    status,
    headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

/** Volta à página do cliente com o retorno num aviso de leitura única (`?retorno=`, seção 24). */
async function clientReturn(
  userId: number,
  clientUlid: string,
  tone: 'success' | 'error',
  message: string,
): Promise<string> {
  const path = CLIENT_ROUTES.show(clientUlid);
  const id = await putFlash(userId, { tone, message });
  if (id !== null) {
    return `${path}?${FLASH_PARAM}=${encodeURIComponent(id)}`;
  }
  return tone === 'success'
    ? withPanelNotice(path, 'nuvem-conectada')
    : withPanelError(path, 'nuvem-falhou');
}

function forbiddenPage(message: string) {
  const content = ERROR_CONTENT[403];
  return standaloneErrorResponse({
    status: 403,
    heading: content.title,
    message,
    todo: content.whatToDo,
    action: { href: ROUTES.agencyHome, label: content.actionLabel },
  });
}

function notFoundPage(message: string) {
  return standaloneErrorResponse({
    status: 404,
    heading: ERROR_CONTENT[404].title,
    message,
    todo: 'Confira a lista de clientes e conecte a nuvem pela página do cliente certo.',
    action: { href: CLIENT_ROUTES.list, label: 'Ir para Clientes' },
  });
}

export async function handleCloudConnectStart(
  request: Request,
  providerSlug: string,
  clientUlid: string,
): Promise<Response> {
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
    const result = await startCloudConnection(
      ctx,
      { providerSlug, clientUlid },
      { sessionId: session.session.id },
    );
    if (result.kind === 'redirect') {
      return redirect(result.url);
    }
    return redirect(
      await clientReturn(
        session.user.id,
        result.clientUlid,
        'error',
        CLOUD_MESSAGES.notConfigured(result.provider),
      ),
    );
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return forbiddenPage(ERROR_CONTENT[403].happened);
    }
    if (error instanceof NotFoundError) {
      return notFoundPage(error.message);
    }
    if (error instanceof ServiceUnavailableError) {
      return redirect(withPanelError(CLIENT_ROUTES.show(clientUlid), 'nuvem-indisponivel'));
    }
    throw error;
  }
}

export async function handleCloudCallback(
  request: Request,
  providerSlug: string,
): Promise<Response> {
  const state = await getSessionState();
  if (state.status === 'deactivated') {
    return redirect(loginUrl(null, 'desativada'), 303);
  }
  if (state.status !== 'active') {
    return redirect(ROUTES.login, 303);
  }
  if (state.user.type !== 'agency') {
    return redirect(ROUTES.clientHome, 303);
  }
  const query = new URL(request.url).searchParams;
  const ctx = await buildRequestContext(state.user);
  try {
    const result = await completeCloudConnection(
      ctx,
      {
        providerSlug,
        state: query.get('state'),
        code: query.get('code'),
        error: query.get('error'),
        errorDescription: query.get('error_description'),
      },
      { sessionId: state.session.id },
    );
    if (result.kind === 'invalid-state') {
      // MIDIA-160, MIDIA-358: página própria com o que aconteceu e o que fazer, sem o `code`
      // nem o `state` no corpo.
      return standaloneErrorResponse({
        status: 403,
        heading: `Autorização do ${CloudProvider.label(result.provider)} recusada`,
        message: CLOUD_MESSAGES.invalidState(result.provider),
        todo: 'Nada foi conectado. A autorização vale por 15 minutos e só neste navegador.',
        action: { href: CLIENT_ROUTES.list, label: 'Ir para Clientes' },
      });
    }
    return redirect(
      await clientReturn(state.user.id, result.clientUlid, result.tone, result.message),
      303,
    );
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return forbiddenPage(
        'A sua conta não tem permissão para conectar a nuvem deste cliente, ou o cliente pertence a outra carteira.',
      );
    }
    if (error instanceof NotFoundError) {
      return notFoundPage(error.message);
    }
    if (error instanceof ServiceUnavailableError) {
      return standaloneErrorResponse({
        status: 503,
        heading: 'Serviço indisponível',
        message: error.message,
        todo: 'Volte à página do cliente e clique em "Conectar" de novo daqui a pouco.',
        action: { href: CLIENT_ROUTES.list, label: 'Ir para Clientes' },
      });
    }
    log.error({ err: error }, 'Erro inesperado no retorno do OAuth da nuvem');
    throw error;
  }
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // MIDIA-079: o token nunca fica em cache (nem no navegador, nem em proxy).
      'Cache-Control': 'no-store, private',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * Token do Google Picker (MIDIA-077 a MIDIA-079, MIDIA-264, MIDIA-351): sempre JSON com `erro`
 * em pt-BR quando recusa — 401 (sessão), 403 (permissão), 404 (conexão inexistente ou que não
 * é do Google), 409 (precisa reconectar), 503 (serviço interno) — para o navegador mostrar o
 * que aconteceu e o que fazer, nunca "reconecte" a quem só não tem permissão.
 */
export async function handlePickerToken(
  _request: Request,
  connectionUlid: string,
): Promise<Response> {
  const state = await getSessionState();
  if (state.status !== 'active') {
    return json(401, { erro: CLOUD_MESSAGES.pickerSession });
  }
  if (state.user.type !== 'agency') {
    return json(403, { erro: CLOUD_MESSAGES.pickerForbidden });
  }
  const ctx = await buildRequestContext(state.user);
  try {
    const result = await issuePickerToken(ctx, { connectionUlid });
    if (result.kind === 'reconnect') {
      // `reconectar`: a conexão precisa ser refeita (a tela mostra "Reconectar"); sem ele, a
      // recusa é passageira (o provedor demorou ou está instável) e basta tentar de novo.
      return json(409, { erro: result.message, reconectar: result.lost });
    }
    return json(200, {
      access_token: result.accessToken,
      expires_at: result.expiresAt,
      api_key: result.apiKey,
      app_id: result.appId,
    });
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return json(403, { erro: CLOUD_MESSAGES.pickerForbidden });
    }
    if (error instanceof NotFoundError) {
      return json(404, { erro: error.message });
    }
    if (error instanceof ServiceUnavailableError) {
      return json(503, { erro: error.message });
    }
    throw error;
  }
}
