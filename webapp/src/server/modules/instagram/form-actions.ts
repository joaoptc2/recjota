import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure } from '@/server/lib/action-result';
import type { PublishLogView } from '@/shared/integrations-view';
import { disconnectInstagramAccount } from './actions/disconnect-account';
import { getAccountPublishLogs } from './queries';

/**
 * Funções prontas para as Server Actions das telas de integrações
 * (`src/app/_actions/integrations.ts`): contexto da sessão, caso de uso e o retorno no
 * formato `ActionResult`. O ULID chega do navegador e é conferido a cada chamada.
 */

/** "Desconectar" (página do cliente e Saúde das integrações). */
export async function disconnectInstagramAction(accountUlid: unknown): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await disconnectInstagramAccount(ctx, { accountUlid });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

/**
 * "Histórico de publicação" de uma conta: autoriza de novo a cada abertura (conta por ULID
 * sem escopo + policy, INSTAGRAM-358), nada vem de estado guardado no navegador.
 */
export async function loadPublishLogsAction(
  accountUlid: unknown,
): Promise<ActionResult<{ logs: PublishLogView[] }>> {
  try {
    const ctx = await getRequestContext();
    return { ok: true, data: { logs: await getAccountPublishLogs(ctx, accountUlid) } };
  } catch (error) {
    return actionFailure(error);
  }
}
