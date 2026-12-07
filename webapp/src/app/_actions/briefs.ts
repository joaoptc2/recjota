'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import { changeBriefStatusAction, createBriefAction } from '@/server/modules/briefs/form-actions';
import { BRIEF_ROUTES } from '@/shared/planning-view';

/**
 * Server Actions de briefings: só repassam para
 * `src/server/modules/briefs/form-actions.ts` (casos de uso); registrar volta
 * para a lista com o aviso; mudar a situação atualiza a tela (`refresh()`).
 */

export type BriefFormState = ActionResult | null;

export async function registrarBriefing(
  _previous: BriefFormState,
  formData: FormData,
): Promise<BriefFormState> {
  const result = await createBriefAction(formData);
  if (result.ok) {
    redirect(result.redirectTo ?? BRIEF_ROUTES.list());
  }
  return result;
}

export async function mudarSituacaoBriefing(
  briefUlid: string,
  status: string,
): Promise<ActionResult> {
  const result = await changeBriefStatusAction(briefUlid, status);
  if (result.ok || result.status === 404) {
    refresh();
  }
  return result;
}
