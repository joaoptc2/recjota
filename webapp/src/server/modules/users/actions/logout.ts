import 'server-only';
import { deleteSessionByToken } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { deleteSubscription } from '@/server/push/subscriptions';
import { ROUTES } from '@/shared/routes';
import { pushEndpointSchema } from '@/shared/schemas/push';

/**
 * Sair (AUTH-008): apaga a sessão do cookie no banco. Só a sessão atual —
 * as de outros dispositivos continuam (decisão em docs/ARQUITETURA.md, 4.1).
 * As inscrições de avisos presas a essa sessão saem junto (cascade,
 * PUSH-SESSAO), também sem JavaScript: quem sai de um aparelho compartilhado
 * não continua recebendo ali os avisos dos clientes dele (seção 23). Com o
 * endereço dos avisos deste aparelho (o botão "Sair" o manda quando o
 * navegador tem inscrição), apaga também a inscrição dele presa a outra
 * sessão sua. Endereço estranho é ignorado.
 */
export async function logout(
  token: string | null | undefined,
  options: { pushEndpoint?: unknown } = {},
): Promise<{ redirectTo: string }> {
  if (token) {
    const userId = await deleteSessionByToken(token);
    const push = pushEndpointSchema.safeParse({ endpoint: options.pushEndpoint });
    if (userId !== null && push.success) {
      await deleteSubscription(getDb(), userId, push.data.endpoint);
    }
  }
  return { redirectTo: ROUTES.login };
}
