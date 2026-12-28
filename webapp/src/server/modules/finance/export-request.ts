import 'server-only';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { getSessionState } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, ValidationError } from '@/server/lib/errors';
import { contentDisposition } from '@/server/lib/file-response';
import { standaloneErrorResponse } from '@/server/lib/standalone-page';
import { FINANCE_ROUTES } from '@/shared/finance-view';
import { loginUrl, ROUTES } from '@/shared/routes';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { exportFinanceCsv } from './export';

/**
 * `GET /api/financeiro/exportar?de=AAAA-MM-DD&ate=AAAA-MM-DD&tipo=movimentos|titulos` (H.7), no
 * molde do CSV das métricas: sem sessão vai para o login (voltando aqui depois); usuário do cliente
 * vai para o portal; sem `finance.view` (o gestor) → 403 e período inválido → 422, cada um com a
 * página de erro própria do handler (o que aconteceu, o que fazer, o botão de volta). Resposta:
 * `text/csv; charset=UTF-8`, download, `Cache-Control: private, no-store` (dado financeiro) e
 * `nosniff`.
 */

const CSV_HEADERS = Object.freeze({
  'Content-Type': 'text/csv; charset=UTF-8',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
});

export const EXPORT_ERROR_TEXT = Object.freeze({
  invalidHeading: 'Não deu para gerar o CSV',
  invalidTodo:
    'Volte para Exportar, escolha a data inicial e a final (até 5 anos, a inicial antes da final) e o tipo do arquivo, e gere de novo.',
  backLabel: 'Voltar para Exportar',
});

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: location, 'Cache-Control': 'no-store' },
  });
}

/** A primeira mensagem de campo da validação (a do período, quase sempre). */
function firstFieldMessage(error: ValidationError): string {
  for (const messages of Object.values(error.fieldErrors)) {
    const first = messages?.[0];
    if (first !== undefined) {
      return first;
    }
  }
  return FINANCE_MESSAGES.exportRange;
}

export async function handleFinanceExport(request: Request): Promise<Response> {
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
    const file = await exportFinanceCsv(ctx, {
      de: url.searchParams.get('de') ?? undefined,
      ate: url.searchParams.get('ate') ?? undefined,
      tipo: url.searchParams.get('tipo') ?? undefined,
    });
    return new Response(file.content, {
      status: 200,
      headers: {
        ...CSV_HEADERS,
        'Content-Disposition': contentDisposition('attachment', file.filename),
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
    if (error instanceof ValidationError) {
      return standaloneErrorResponse({
        status: 422,
        heading: EXPORT_ERROR_TEXT.invalidHeading,
        message: firstFieldMessage(error),
        todo: EXPORT_ERROR_TEXT.invalidTodo,
        action: { href: FINANCE_ROUTES.export, label: EXPORT_ERROR_TEXT.backLabel },
      });
    }
    throw error;
  }
}
