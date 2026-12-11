import 'server-only';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { getSessionState } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, NotFoundError, ServiceUnavailableError } from '@/server/lib/errors';
import { contentDisposition } from '@/server/lib/file-response';
import { standaloneErrorResponse } from '@/server/lib/standalone-page';
import { loginUrl, ROUTES } from '@/shared/routes';
import { SYSTEM_HEALTH_TEXT } from '@/shared/rules/system-health';
import { openBackupDownload } from './backups';

/**
 * `GET /painel/configuracoes/backups/<arquivo>` (o `painel.settings.backup` do Laravel): o route
 * handler só delega para cá (ARQUITETURA §29).
 *
 * - Sem sessão vai ao login voltando para cá; usuário do cliente vai para `/portal` (como o
 *   layout do painel: no Laravel, 403 — divergência de AUTH-090/CLIENTES-123, §15).
 * - Agência sem `viewAny` em Setting (gestor, criador) → 403, antes de qualquer checagem do nome.
 * - Nome fora da allowlist, inexistente ou recusado (link simbólico, fora da pasta) → 404 com a
 *   mensagem do Laravel e o que fazer; pasta ilegível → 503 com o que conferir.
 * - Resposta em stream, `application/gzip`, anexo com o nome do arquivo (RFC 6266),
 *   `Cache-Control: private, no-store`; `HEAD` só os cabeçalhos.
 */

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

const BACK_TO_SETTINGS = { href: '/painel/configuracoes', label: 'Voltar a Configurações' };

export async function handleBackupDownload(request: Request, name: string): Promise<Response> {
  const url = new URL(request.url);
  const session = await getSessionState();
  if (session.status === 'deactivated') {
    return redirect(loginUrl(null, 'desativada'));
  }
  if (session.status !== 'active') {
    return redirect(loginUrl(url.pathname));
  }
  if (session.user.type !== 'agency') {
    return redirect(ROUTES.clientHome);
  }
  const ctx = await buildRequestContext(session.user);
  try {
    const backup = await openBackupDownload(ctx, name);
    const headers = {
      'Content-Type': 'application/gzip',
      'Content-Length': String(backup.size),
      'Content-Disposition': contentDisposition('attachment', backup.name),
      'Cache-Control': 'private, no-store',
      'Last-Modified': backup.modifiedAt.toUTCString(),
      'X-Content-Type-Options': 'nosniff',
    };
    // Sem corpo (HEAD ou arquivo vazio), o arquivo aberto é fechado aqui: sem stream, ninguém o
    // fecharia (o FileHandle ficaria para o coletor de lixo, com o aviso DEP0137 do Node).
    if (request.method.toUpperCase() === 'HEAD' || backup.size === 0) {
      await backup.close();
      return new Response(null, { status: 200, headers });
    }
    return new Response(backup.stream(), { status: 200, headers });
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
      return standaloneErrorResponse({
        status: 404,
        heading: 'Backup não encontrado',
        message: SYSTEM_HEALTH_TEXT.backupNotFound,
        todo: SYSTEM_HEALTH_TEXT.backupNotFoundTodo,
        action: BACK_TO_SETTINGS,
      });
    }
    if (error instanceof ServiceUnavailableError) {
      return standaloneErrorResponse({
        status: 503,
        heading: 'Backups indisponíveis agora',
        message: error.message,
        todo: 'Se continuar, confira no servidor o volume "backups" ("docker compose ps backup").',
        action: BACK_TO_SETTINGS,
      });
    }
    throw error;
  }
}
