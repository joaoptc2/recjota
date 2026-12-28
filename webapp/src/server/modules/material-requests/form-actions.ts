import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import { ValidationError } from '@/server/lib/errors';
import { PANEL_NOTICE_PARAM } from '@/shared/panel-notices';
import { MATERIAL_ROUTES } from '@/shared/rules/material-requests';
import { itemsFromRows, MATERIAL_FORM_FIELDS } from '@/shared/schemas/material-requests';
import { removeMaterialFile } from './actions/files';
import { markMaterialItem, registerMaterialOnBehalf, reviewMaterialItem } from './actions/items';
import {
  cancelMaterialRequest,
  completeMaterialRequest,
  saveMaterialRequest,
  sendMaterialRequest,
} from './actions/requests';

/**
 * Funções prontas para as Server Actions dos pedidos de material (ESPEC-FASE-5, FA.5; trilha A2):
 * chamam o caso de uso e devolvem `ActionResult` em pt-BR (nunca erro 500 cru). Erro de validação
 * sem campo na tela vira a própria mensagem do campo (os botões dos itens não têm campo próprio).
 */

function texts(formData: FormData, name: string): string[] {
  return formData.getAll(name).filter((value): value is string => typeof value === 'string');
}

/** Falha dos botões dos itens: a mensagem do primeiro campo, se o erro geral for o genérico. */
function itemFailure(error: unknown): ActionResult {
  const failure = actionFailure(error);
  if (error instanceof ValidationError) {
    const first = Object.values(error.fieldErrors).flat()[0];
    return first === undefined ? failure : { ...failure, message: first };
  }
  return failure;
}

/** "Salvar rascunho" (novo ou edição): volta para o detalhe do pedido, com o aviso `?aviso=`. */
export async function saveMaterialRequestAction(
  formData: FormData,
): Promise<ActionResult<{ ulid: string; created: boolean }>> {
  try {
    const ctx = await getRequestContext();
    const saved = await saveMaterialRequest(ctx, {
      requestUlid: formText(formData, 'requestUlid') ?? null,
      clientUlid: formText(formData, MATERIAL_FORM_FIELDS.clientUlid) ?? '',
      title: formText(formData, MATERIAL_FORM_FIELDS.title) ?? '',
      message: formText(formData, MATERIAL_FORM_FIELDS.message) ?? null,
      dueOn: formText(formData, MATERIAL_FORM_FIELDS.dueOn) ?? null,
      contentIdeaUlid: formText(formData, MATERIAL_FORM_FIELDS.contentIdeaUlid) ?? null,
      items: itemsFromRows({
        labels: texts(formData, MATERIAL_FORM_FIELDS.itemLabel),
        hints: texts(formData, MATERIAL_FORM_FIELDS.itemHint),
        kinds: texts(formData, MATERIAL_FORM_FIELDS.itemKind),
        required: texts(formData, MATERIAL_FORM_FIELDS.itemRequired),
      }),
    });
    return {
      ok: true,
      message: saved.message,
      redirectTo: `${MATERIAL_ROUTES.show(saved.request.ulid)}?${PANEL_NOTICE_PARAM}=pedido-material-salvo`,
      data: { ulid: saved.request.ulid, created: saved.created },
    };
  } catch (error) {
    return actionFailure(error);
  }
}

export async function sendMaterialRequestAction(requestUlid: unknown): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await sendMaterialRequest(ctx, { requestUlid });
    return { ok: true, message: result.message };
  } catch (error) {
    return itemFailure(error);
  }
}

export async function cancelMaterialRequestAction(requestUlid: unknown): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await cancelMaterialRequest(ctx, { requestUlid });
    return { ok: true, message: result.message };
  } catch (error) {
    return itemFailure(error);
  }
}

export async function completeMaterialRequestAction(requestUlid: unknown): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await completeMaterialRequest(ctx, { requestUlid });
    return { ok: true, message: result.message };
  } catch (error) {
    return itemFailure(error);
  }
}

/** "Aceitar", "Pedir de novo" (com recado) ou "Dispensar". */
export async function reviewMaterialItemAction(
  itemUlid: unknown,
  outcome: unknown,
  note: unknown,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await reviewMaterialItem(ctx, { itemUlid, outcome, note });
    return { ok: true, message: result.message };
  } catch (error) {
    return itemFailure(error);
  }
}

/** Portal: "Marcar como enviado" (com o texto, se for item de texto) ou "Não tenho isso". */
export async function markMaterialItemAction(
  itemUlid: unknown,
  outcome: unknown,
  text: unknown,
  note: unknown,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await markMaterialItem(ctx, { itemUlid, outcome, text, note });
    return { ok: true, message: result.message };
  } catch (error) {
    return itemFailure(error);
  }
}

/** "Registrar em nome do cliente". */
export async function registerMaterialOnBehalfAction(
  itemUlid: unknown,
  text: unknown,
  note: unknown,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await registerMaterialOnBehalf(ctx, { itemUlid, text, note });
    return { ok: true, message: result.message };
  } catch (error) {
    return itemFailure(error);
  }
}

/** "Remover" um arquivo do item. */
export async function removeMaterialFileAction(mediaUlid: unknown): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await removeMaterialFile(ctx, { mediaUlid });
    return { ok: true, message: result.message };
  } catch (error) {
    return itemFailure(error);
  }
}
