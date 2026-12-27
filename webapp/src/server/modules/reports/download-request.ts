import 'server-only';
import { ERROR_CONTENT, PORTAL_FORBIDDEN_CONTENT } from '@/components/errors/error-content';
import { getSessionState } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { contentDisposition, fileResponse } from '@/server/lib/file-response';
import { standaloneErrorResponse } from '@/server/lib/standalone-page';
import { getStorage } from '@/server/storage';
import { loginUrl, ROUTES } from '@/shared/routes';
import { REPORT_MESSAGES } from '@/shared/rules/reports';
import { pollClientReports, ReportNotFoundError, resolveReportDownload } from './queries';

/**
 * Route handlers do PDF (só delegam para cá; ARQUITETURA §28):
 *
 * - `GET /relatorios/<ulid>/baixar` (`reports.download` do Laravel, METRICAS-108, METRICAS-151):
 *   mesma rota para painel e portal; sem sessão vai ao login (voltando aqui). A policy decide
 *   (outro cliente → 403); inexistente, arquivado ou com o arquivo sumido → 404 com a página que
 *   diz o que fazer (a mensagem do Laravel chega ao usuário, METRICAS-253). Resposta em stream,
 *   `application/pdf`, anexo com `relatorio-AAAA-MM-{cliente}.pdf` (RFC 6266, com `filename*`),
 *   `Cache-Control: private, no-store`.
 * - `GET /painel/relatorios/<cliente>/pdfs`: a lista da seção em JSON, que a agência confere
 *   enquanto um PDF é gerado (sem cache).
 */

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: location, 'Cache-Control': 'no-store' },
  });
}

export async function handleReportDownload(
  request: Request,
  reportUlid: string,
): Promise<Response> {
  const url = new URL(request.url);
  const session = await getSessionState();
  if (session.status === 'deactivated') {
    return redirect(loginUrl(null, 'desativada'));
  }
  if (session.status !== 'active') {
    return redirect(loginUrl(url.pathname));
  }
  const portal = session.user.type !== 'agency';
  const back = portal
    ? { href: '/portal/relatorios', label: 'Ir para Relatórios' }
    : { href: '/painel/relatorios', label: 'Ir para Relatórios' };
  const ctx = await buildRequestContext(session.user);
  try {
    const file = await resolveReportDownload(ctx, reportUlid);
    return fileResponse({
      storage: getStorage(),
      relativePath: file.relativePath,
      info: file.info,
      contentType: 'application/pdf',
      method: request.method,
      rangeHeader: request.headers.get('range'),
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Disposition': contentDisposition('attachment', file.filename),
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) {
      // ESPEC-FASE-5, P-D19: o portal recebe o texto próprio, sem "módulo" nem "permissão".
      const content = portal ? PORTAL_FORBIDDEN_CONTENT : ERROR_CONTENT[403];
      return standaloneErrorResponse({
        status: 403,
        heading: content.title,
        message: content.happened,
        todo: content.whatToDo,
        action: {
          href: portal ? ROUTES.clientHome : ROUTES.agencyHome,
          label: content.actionLabel,
        },
      });
    }
    if (error instanceof NotFoundError) {
      const fileMissing = error instanceof ReportNotFoundError && error.reason === 'file_missing';
      return standaloneErrorResponse({
        status: 404,
        heading: fileMissing ? 'Arquivo do relatório não encontrado' : ERROR_CONTENT[404].title,
        message: fileMissing && portal ? REPORT_MESSAGES.fileMissingPortal : error.message,
        todo: fileMissing
          ? portal
            ? REPORT_MESSAGES.fileMissingTodoPortal
            : REPORT_MESSAGES.fileMissingTodo
          : ERROR_CONTENT[404].whatToDo,
        action: back,
      });
    }
    throw error;
  }
}

export async function handleReportListPoll(clientUlid: string): Promise<Response> {
  const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const session = await getSessionState();
  if (session.status !== 'active') {
    return new Response(null, { status: 401, headers: noStore });
  }
  if (session.user.type !== 'agency') {
    return new Response(null, { status: 403, headers: noStore });
  }
  try {
    const list = await pollClientReports(await buildRequestContext(session.user), clientUlid);
    return Response.json(list, { headers: noStore });
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return new Response(null, { status: 403, headers: noStore });
    }
    if (error instanceof NotFoundError) {
      return new Response(null, { status: 404, headers: noStore });
    }
    throw error;
  }
}
