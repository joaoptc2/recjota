import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formFields } from '@/server/lib/action-result';
import { withPanelNotice } from '@/shared/panel-notices';
import { CAMPAIGN_ROUTES } from '@/shared/planning-view';
import { CAMPAIGN_FORM_FIELDS } from '@/shared/schemas/campaigns';
import { createCampaign, updateCampaign } from './actions/save-campaign';

/**
 * Funções prontas para as Server Actions de campanhas: o sucesso volta para a
 * lista do cliente com o aviso (chave conhecida na URL); o erro devolve os
 * erros por campo e o que foi digitado.
 */

const FIELDS = Object.values(CAMPAIGN_FORM_FIELDS);

function values(fields: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of FIELDS) {
    out[name] = fields[name] ?? '';
  }
  return out;
}

export async function createCampaignAction(formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, FIELDS);
  try {
    const ctx = await getRequestContext();
    const { clientUlid } = await createCampaign(ctx, fields);
    return {
      ok: true,
      redirectTo: withPanelNotice(CAMPAIGN_ROUTES.list(clientUlid), 'campanha-criada'),
    };
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

export async function updateCampaignAction(
  campaignUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, FIELDS);
  try {
    const ctx = await getRequestContext();
    const { clientUlid } = await updateCampaign(ctx, campaignUlid, fields);
    return {
      ok: true,
      redirectTo: withPanelNotice(CAMPAIGN_ROUTES.list(clientUlid), 'campanha-salva'),
    };
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}
