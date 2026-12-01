import 'server-only';
import { headers } from 'next/headers';
import { safeRedirectPath } from '@/shared/routes';

/**
 * Caminho da requisição atual (`/painel/clientes?x=1`), gravado pelo
 * `src/proxy.ts` num cabeçalho da requisição. Layouts não recebem o caminho
 * do Next; os guardas usam isto para o login voltar à URL pretendida.
 * Sempre passa por `safeRedirectPath` (nunca vira redirecionamento aberto).
 */
export const REQUEST_PATH_HEADER = 'x-request-path';

export async function currentRequestPath(): Promise<string | undefined> {
  const value = (await headers()).get(REQUEST_PATH_HEADER);
  return safeRedirectPath(value) ?? undefined;
}
