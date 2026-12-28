import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure } from '@/server/lib/action-result';
import { retryFailedPost } from './actions/retry-post';

/**
 * Funções prontas para as Server Actions do motor (`src/app/_actions/publishing.ts`): contexto
 * da sessão, caso de uso e o retorno no formato `ActionResult`.
 */
export async function retryFailedPostAction(postUlid: unknown): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await retryFailedPost(ctx, { postUlid });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}
