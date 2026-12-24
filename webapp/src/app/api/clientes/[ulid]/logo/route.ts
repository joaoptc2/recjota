import { createHash } from 'node:crypto';
import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import type { ActionResult } from '@/server/lib/action-result';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { uploadClientLogoRequest } from '@/server/modules/clients/form-actions';
import { getClientLogo } from '@/server/modules/clients/queries';
import { CLIENT_ROUTES, withPanelError, withPanelNotice } from '@/shared/panel-notices';
import { ROUTES } from '@/shared/routes';

/**
 * Logo do cliente (`GET /midia/logo/{client}` do Laravel, CLIENTES-011): só
 * com sessão e `view` no cliente (painel e portal usam a mesma rota; a
 * policy decide). WebP do disco privado, `nosniff`. Sem sessão → 401; cliente
 * alheio → 403; sem logo, arquivo ausente ou cliente inexistente → 404.
 *
 * Cache: `private, no-cache` com `ETag` (hash do arquivo): o navegador revalida a cada uso (304
 * sem corpo quando nada mudou) e, depois de "Sair", a revalidação sem sessão é 401 — com o
 * `max-age=3600` de antes (o do Laravel), a logo abria do cache HTTP por até 1 hora sem sessão
 * (revisão E3, o mesmo da entrega de mídia).
 */
const PRIVATE_REVALIDATE = 'private, no-cache';

function logoEntityTag(content: Uint8Array): string {
  return `"${createHash('sha256').update(content).digest('base64url').slice(0, 27)}"`;
}

function matchesEntityTag(header: string | null, etag: string): boolean {
  if (header === null) {
    return false;
  }
  const bare = etag.replace(/^W\//, '');
  return header
    .split(',')
    .map((tag) => tag.trim())
    .some((tag) => tag === '*' || tag.replace(/^W\//, '') === bare);
}

export async function GET(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, { status: 401, headers: noStore });
  }
  try {
    const content = await getClientLogo(await buildRequestContext(user), ulid);
    const etag = logoEntityTag(content);
    if (matchesEntityTag(request.headers.get('if-none-match'), etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': PRIVATE_REVALIDATE,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    return new Response(new Uint8Array(content), {
      status: 200,
      headers: {
        'Content-Type': 'image/webp',
        'Content-Length': String(content.byteLength),
        'Cache-Control': PRIVATE_REVALIDATE,
        ETag: etag,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    if (error instanceof NotFoundError) {
      return new Response(null, { status: 404, headers: noStore });
    }
    if (error instanceof ForbiddenError) {
      return new Response(null, { status: 403, headers: noStore });
    }
    throw error;
  }
}

/**
 * Envio da logo (multipart, campo `logo`). Fica num route handler, não numa
 * Server Action, para as Server Actions continuarem no limite padrão de
 * 1 MB do Next: aqui o corpo é lido com teto próprio e um arquivo grande
 * recebe 413 com a mensagem do campo, em vez da página de erro 500 que o
 * Next mostra quando uma Server Action passa do limite. Regras no
 * `uploadClientLogoRequest` (mesma origem, sessão, teto, caso de uso).
 *
 * O formulário com JavaScript pede JSON (`Accept: application/json`) e
 * recebe o `ActionResult`. Sem JavaScript (envio nativo do formulário), a
 * resposta é um 303 de volta à edição com o aviso ou o erro por chave
 * conhecida (`?aviso=logo-salva`, `?erro=logo-recusada`), ou para o login.
 */
export async function POST(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  const result = await uploadClientLogoRequest(ulid, request);
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (request.headers.get('accept')?.includes('application/json')) {
    return Response.json(result, { status: result.ok ? 200 : result.status, headers });
  }
  return new Response(null, {
    status: 303,
    headers: { ...headers, Location: noScriptDestination(ulid, result) },
  });
}

function noScriptDestination(ulid: string, result: ActionResult): string {
  if (result.ok) {
    return withPanelNotice(CLIENT_ROUTES.edit(ulid), 'logo-salva');
  }
  if (result.status === 401) {
    return ROUTES.login;
  }
  // 403/404 caem na própria página de edição, que responde com a página de erro.
  const refused = result.status === 413 || result.status === 422;
  return withPanelError(CLIENT_ROUTES.edit(ulid), refused ? 'logo-recusada' : 'logo-falhou');
}
