import 'server-only';
import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext, getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formFields } from '@/server/lib/action-result';
import { PayloadTooLargeError } from '@/server/lib/errors';
import { readFormDataWithLimit } from '@/server/lib/request-body';
import { assertSameOrigin } from '@/server/lib/request-guards';
import { CLIENT_ROUTES, withPanelNotice } from '@/shared/panel-notices';
import { LOGO_FIELD, LOGO_MESSAGES, LOGO_REQUEST_MAX_BYTES } from '@/shared/schemas/clients';
import { removeClientLogo, uploadClientLogo } from './actions/client-logo';
import { createClient } from './actions/create-client';
import { saveClientSettings } from './actions/save-client-settings';
import { updateClient } from './actions/update-client';

/**
 * Funções prontas para as Server Actions do módulo de clientes: recebem o
 * FormData, chamam o caso de uso e devolvem `ActionResult` em pt-BR (erros
 * por campo e os valores digitados para reapresentar o formulário).
 */

const CLIENT_FIELDS = [
  'name',
  'legalName',
  'document',
  'timezone',
  'contractStart',
  'status',
  'notes',
  'primaryColor',
] as const;

function clientValues(fields: Record<(typeof CLIENT_FIELDS)[number], string | undefined>) {
  const values: Record<string, string> = {};
  for (const name of CLIENT_FIELDS) {
    values[name] = fields[name] ?? '';
  }
  return values;
}

/** "Cadastrar cliente": sucesso leva à página do cliente com o aviso. */
export async function createClientAction(formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, CLIENT_FIELDS);
  try {
    const ctx = await getRequestContext();
    const client = await createClient(ctx, fields);
    return {
      ok: true,
      redirectTo: withPanelNotice(CLIENT_ROUTES.show(client.ulid), 'cliente-criado'),
    };
  } catch (error) {
    return actionFailure(error, { values: clientValues(fields) });
  }
}

/** "Salvar dados do cliente". */
export async function updateClientAction(
  clientUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, CLIENT_FIELDS);
  try {
    const ctx = await getRequestContext();
    const result = await updateClient(ctx, clientUlid, fields);
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values: clientValues(fields) });
  }
}

const SETTINGS_FIELDS = [
  'approvalRequired',
  'internalReviewRequired',
  'autoPublishOnApproval',
  'approvalDeadlineHours',
  'brandGuidelines',
] as const;

/** "Salvar configuração de aprovação". */
export async function saveClientSettingsAction(
  clientUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, SETTINGS_FIELDS);
  try {
    const ctx = await getRequestContext();
    const result = await saveClientSettings(ctx, clientUlid, fields);
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, {
      values: {
        approvalRequired: fields.approvalRequired ?? '',
        internalReviewRequired: fields.internalReviewRequired ?? '',
        autoPublishOnApproval: fields.autoPublishOnApproval ?? '',
        approvalDeadlineHours: fields.approvalDeadlineHours ?? '',
        brandGuidelines: fields.brandGuidelines ?? '',
      },
    });
  }
}

/**
 * "Enviar logo" (`POST /api/clientes/<ulid>/logo`, route handler; não é
 * Server Action para as Server Actions ficarem no limite padrão de 1 MB):
 * mesma origem (CSRF), sessão (sem ela, 401 com mensagem), corpo lido com
 * teto (`LOGO_REQUEST_MAX_BYTES`: acima disso, 413 com a mensagem do campo,
 * sem ler o resto) e o caso de uso, que confere a policy, o tipo real e o
 * tamanho do arquivo.
 */
export async function uploadClientLogoRequest(
  clientUlid: string,
  request: Request,
): Promise<ActionResult> {
  try {
    assertSameOrigin(request);
    const user = await getCurrentUser();
    if (user === null) {
      return { ok: false, message: LOGO_MESSAGES.sessionExpired, errors: {}, status: 401 };
    }
    const ctx = await buildRequestContext(user);
    const formData = await readFormDataWithLimit(
      request,
      LOGO_REQUEST_MAX_BYTES,
      LOGO_MESSAGES.required,
    );
    const result = await uploadClientLogo(ctx, clientUlid, formData.get(LOGO_FIELD));
    return { ok: true, message: result.message };
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return {
        ok: false,
        message: LOGO_MESSAGES.tooLarge,
        errors: { [LOGO_FIELD]: [LOGO_MESSAGES.tooLarge] },
        status: 413,
      };
    }
    return actionFailure(error);
  }
}

/** "Remover logo". */
export async function removeClientLogoAction(clientUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await removeClientLogo(ctx, clientUlid);
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}
