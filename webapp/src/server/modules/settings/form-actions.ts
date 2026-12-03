import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formFields } from '@/server/lib/action-result';
import { saveAgencyBranding } from './actions/save-agency-branding';

/**
 * Funções prontas para as Server Actions de Configurações (recebem o
 * FormData, chamam o caso de uso e devolvem `ActionResult` em pt-BR).
 */

const BRANDING_FIELDS = ['agencyName', 'supportEmail', 'primaryColor'] as const;

/** "Salvar dados da agência". Sucesso devolve os valores normalizados para o formulário. */
export async function saveAgencyBrandingAction(
  formData: FormData,
): Promise<ActionResult<{ agencyName: string; supportEmail: string; primaryColor: string }>> {
  const fields = formFields(formData, BRANDING_FIELDS);
  try {
    const ctx = await getRequestContext();
    const result = await saveAgencyBranding(ctx, fields);
    return { ok: true, message: result.message, data: result.data };
  } catch (error) {
    return actionFailure(error, {
      values: {
        agencyName: fields.agencyName ?? '',
        supportEmail: fields.supportEmail ?? '',
        primaryColor: fields.primaryColor ?? '',
      },
    });
  }
}
