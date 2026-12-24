import 'server-only';
import { FLASH_PARAM, putFlash } from '@/server/lib/flash';
import { CLIENT_ROUTES, withPanelError, withPanelNotice } from '@/shared/panel-notices';

/**
 * Volta à página do cliente com o retorno do OAuth: o texto (com o @, o cliente, a data, o
 * `error_description`) fica no aviso de leitura única do usuário (`?retorno=<id>`,
 * `src/server/lib/flash.ts`); com o Redis fora, a página mostra o texto genérico pela chave
 * fixa (`?aviso=instagram-conectado` / `?erro=instagram-falhou`).
 */
export async function clientReturnUrl(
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
    ? withPanelNotice(path, 'instagram-conectado')
    : withPanelError(path, 'instagram-falhou');
}
