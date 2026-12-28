import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import { ValidationError } from '@/server/lib/errors';
import { PANEL_NOTICE_PARAM } from '@/shared/panel-notices';
import { CONSENT_ROUTES } from '@/shared/rules/consents';
import { CONSENT_FORM_FIELDS } from '@/shared/schemas/consents';
import { setMediaPatientPresence } from '../media/actions/patient-presence';
import {
  acknowledgeTakedown,
  createImageConsent,
  deleteImageConsent,
  revokeImageConsent,
  updateImageConsent,
} from './actions/consents';
import { linkConsentMedia, unlinkConsentMedia } from './actions/links';

/**
 * Funções prontas para as Server Actions das autorizações de imagem (ESPEC-FASE-5, C.5; trilha C1):
 * chamam o caso de uso e devolvem `ActionResult` em pt-BR (nunca erro 500 cru). Os botões sem campo
 * próprio mostram a mensagem do primeiro campo recusado.
 */

function texts(formData: FormData, name: string): string[] {
  return formData.getAll(name).filter((value): value is string => typeof value === 'string');
}

function buttonFailure(error: unknown): ActionResult {
  const failure = actionFailure(error);
  if (error instanceof ValidationError) {
    const first = Object.values(error.fieldErrors).flat()[0];
    return first === undefined ? failure : { ...failure, message: first };
  }
  return failure;
}

function consentFields(formData: FormData) {
  return {
    subjectKind: formText(formData, CONSENT_FORM_FIELDS.subjectKind) ?? '',
    subjectName: formText(formData, CONSENT_FORM_FIELDS.subjectName) ?? '',
    subjectIsMinor: formText(formData, CONSENT_FORM_FIELDS.subjectIsMinor) ?? null,
    guardianName: formText(formData, CONSENT_FORM_FIELDS.guardianName) ?? null,
    purpose: formText(formData, CONSENT_FORM_FIELDS.purpose) ?? '',
    channels: texts(formData, CONSENT_FORM_FIELDS.channels),
    signedOn: formText(formData, CONSENT_FORM_FIELDS.signedOn) ?? '',
    validUntil: formText(formData, CONSENT_FORM_FIELDS.validUntil) ?? null,
  };
}

/** Os valores do formulário de volta para a tela (o que a pessoa digitou não se perde). */
function formValues(formData: FormData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of Object.values(CONSENT_FORM_FIELDS)) {
    const value = formText(formData, name);
    if (value !== undefined) {
      values[name] = value;
    }
  }
  return values;
}

export interface CreatedConsentData {
  consentUlid: string;
  detailUrl: string;
  uploadUrl: string;
}

/**
 * "Cadastrar autorização": cria o termo (sem o arquivo) e devolve onde enviar o arquivo; quem chama
 * envia o termo pela porta de anexos e vai para o detalhe.
 */
export async function createConsentAction(
  formData: FormData,
): Promise<ActionResult<CreatedConsentData>> {
  try {
    const ctx = await getRequestContext();
    const saved = await createImageConsent(ctx, {
      clientUlid: formText(formData, CONSENT_FORM_FIELDS.clientUlid) ?? '',
      ...consentFields(formData),
    });
    const detailUrl = CONSENT_ROUTES.show(saved.clientUlid, saved.consent.ulid);
    return {
      ok: true,
      message: saved.message,
      data: {
        consentUlid: saved.consent.ulid,
        detailUrl,
        uploadUrl: CONSENT_ROUTES.upload(saved.consent.ulid),
      },
      redirectTo: `${detailUrl}?${PANEL_NOTICE_PARAM}=autorizacao-cadastrada`,
    };
  } catch (error) {
    return actionFailure(error, { values: formValues(formData) });
  }
}

export async function updateConsentAction(formData: FormData): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const saved = await updateImageConsent(ctx, {
      consentUlid: formText(formData, 'consentUlid') ?? '',
      ...consentFields(formData),
    });
    return { ok: true, message: saved.message };
  } catch (error) {
    return actionFailure(error, { values: formValues(formData) });
  }
}

export async function revokeConsentAction(
  consentUlid: unknown,
  note: unknown,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await revokeImageConsent(ctx, { consentUlid, note });
    return { ok: true, message: result.message };
  } catch (error) {
    return buttonFailure(error);
  }
}

export async function deleteConsentAction(formData: FormData): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await deleteImageConsent(ctx, {
      consentUlid: formText(formData, 'consentUlid') ?? '',
      confirmation: formText(formData, 'confirmation') ?? '',
    });
    return {
      ok: true,
      message: result.message,
      redirectTo: `${CONSENT_ROUTES.list(result.clientUlid)}?${PANEL_NOTICE_PARAM}=autorizacao-excluida`,
    };
  } catch (error) {
    return actionFailure(error);
  }
}

export async function linkConsentMediaAction(
  consentUlid: unknown,
  mediaUlids: unknown,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await linkConsentMedia(ctx, { consentUlid, mediaUlids });
    return { ok: true, message: result.message };
  } catch (error) {
    return buttonFailure(error);
  }
}

export async function unlinkConsentMediaAction(
  consentUlid: unknown,
  mediaUlid: unknown,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await unlinkConsentMedia(ctx, { consentUlid, mediaUlid });
    return { ok: true, message: result.message };
  } catch (error) {
    return buttonFailure(error);
  }
}

export async function acknowledgeTakedownAction(
  consentUlid: unknown,
  postUlid: unknown,
  note: unknown,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await acknowledgeTakedown(ctx, { consentUlid, postUlid, note });
    return { ok: true, message: result.message };
  } catch (error) {
    return buttonFailure(error);
  }
}

export async function setPatientPresenceAction(input: {
  mediaUlid: unknown;
  presence: unknown;
  expectedPresence: unknown;
  origin?: unknown;
}): Promise<ActionResult<{ presence: string }>> {
  try {
    const ctx = await getRequestContext();
    const result = await setMediaPatientPresence(ctx, input);
    return { ok: true, message: result.message, data: { presence: result.presence } };
  } catch (error) {
    const failure = buttonFailure(error);
    return failure;
  }
}
