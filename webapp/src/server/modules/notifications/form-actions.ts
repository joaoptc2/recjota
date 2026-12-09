import 'server-only';
import { getSessionState } from '@/server/auth/current-user';
import { getRequestMeta } from '@/server/auth/request-meta';
import { getRequestContext, type RequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure } from '@/server/lib/action-result';
import { ForbiddenError } from '@/server/lib/errors';
import { PUSH_MESSAGES } from '@/shared/rules/push';
import {
  getPushSubscriptionStatus,
  subscribeToPush,
  unsubscribeFromPush,
} from './actions/push-subscriptions';

/**
 * Funções prontas para as Server Actions do botão "Avisos neste aparelho"
 * (`src/app/_actions/push.ts`): chamam o caso de uso e devolvem
 * `ActionResult` em pt-BR, nunca erro 500 por entrada estranha.
 */

/** Quem está logado e a sessão do cookie deste navegador (a inscrição fica presa a ela). */
async function sessionContext(): Promise<{ ctx: RequestContext; sessionId: number }> {
  const ctx = await getRequestContext();
  const state = await getSessionState();
  if (state.status !== 'active') {
    throw new ForbiddenError();
  }
  return { ctx, sessionId: state.session.id };
}

export async function subscribePushAction(input: unknown): Promise<ActionResult> {
  try {
    const { ctx, sessionId } = await sessionContext();
    const meta = await getRequestMeta();
    await subscribeToPush(ctx, input, { sessionId, userAgent: meta.userAgent });
    return { ok: true, message: PUSH_MESSAGES.enabled };
  } catch (error) {
    return actionFailure(error);
  }
}

export async function unsubscribePushAction(input: unknown): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    await unsubscribeFromPush(ctx, input);
    return { ok: true, message: PUSH_MESSAGES.disabled };
  } catch (error) {
    return actionFailure(error);
  }
}

export async function pushStatusAction(
  input: unknown,
): Promise<ActionResult<{ subscribed: boolean }>> {
  try {
    const { ctx, sessionId } = await sessionContext();
    return { ok: true, data: await getPushSubscriptionStatus(ctx, input, { sessionId }) };
  } catch (error) {
    return actionFailure(error);
  }
}
