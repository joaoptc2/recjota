'use server';

import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  createCampaignAction,
  updateCampaignAction,
} from '@/server/modules/campaigns/form-actions';
import { CAMPAIGN_ROUTES } from '@/shared/planning-view';

/**
 * Server Actions de campanhas: só repassam para
 * `src/server/modules/campaigns/form-actions.ts` (casos de uso) e, no
 * sucesso, voltam para a lista com o aviso.
 */

export type CampaignFormState = ActionResult | null;

export async function criarCampanha(
  _previous: CampaignFormState,
  formData: FormData,
): Promise<CampaignFormState> {
  const result = await createCampaignAction(formData);
  if (result.ok) {
    redirect(result.redirectTo ?? CAMPAIGN_ROUTES.list());
  }
  return result;
}

export async function salvarCampanha(
  campaignUlid: string,
  _previous: CampaignFormState,
  formData: FormData,
): Promise<CampaignFormState> {
  const result = await updateCampaignAction(campaignUlid, formData);
  if (result.ok) {
    redirect(result.redirectTo ?? CAMPAIGN_ROUTES.list());
  }
  return result;
}
