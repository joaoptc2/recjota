'use server';

import type { ActionResult } from '@/server/lib/action-result';
import {
  pushStatusAction,
  subscribePushAction,
  unsubscribePushAction,
} from '@/server/modules/notifications/form-actions';

/**
 * Server Actions do botão "Avisos neste aparelho" (painel e portal): só
 * repassam para `src/server/modules/notifications/form-actions.ts`. Nada de
 * `refresh()`: o estado do botão é do navegador (a inscrição vive nele).
 */
export async function ativarAvisos(subscription: unknown): Promise<ActionResult> {
  return subscribePushAction(subscription);
}

export async function desativarAvisos(input: unknown): Promise<ActionResult> {
  return unsubscribePushAction(input);
}

export async function conferirAvisos(
  input: unknown,
): Promise<ActionResult<{ subscribed: boolean }>> {
  return pushStatusAction(input);
}
