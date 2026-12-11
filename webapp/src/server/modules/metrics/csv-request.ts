import 'server-only';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { getSessionState } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { contentDisposition } from '@/server/lib/file-response';
import { standaloneErrorResponse } from '@/server/lib/standalone-page';
import { loginUrl, ROUTES } from '@/shared/routes';
import { exportMetricsCsv } from './csv';

/**
 * `GET /painel/relatorios/<cliente>/exportar.csv?dias=&mes=` (`painel.reports.export` do
 * Laravel): sem sessão vai para o login (voltando aqui depois); usuário do cliente vai para o
 * portal (o middleware `agency`); negativa da policy → 403 e cliente inexistente → 404, com a
 * página de erro própria do handler. Resposta: `text/csv; charset=UTF-8`, download com o nome
 * `metricas-…csv` e `Cache-Control: no-store`, como no Laravel.
 */

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

export async function handleMetricsCsv(request: Request, clientUlid: string): Promise<Response> {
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
    const file = await exportMetricsCsv(ctx, {
      clientUlid,
      query: {
        dias: url.searchParams.get('dias') ?? undefined,
        mes: url.searchParams.get('mes') ?? undefined,
      },
    });
    return new Response(file.content, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=UTF-8',
        'Content-Disposition': contentDisposition('attachment', file.filename),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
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
        action: { href: '/painel/relatorios', label: 'Ir para Relatórios' },
      });
    }
    throw error;
  }
}
