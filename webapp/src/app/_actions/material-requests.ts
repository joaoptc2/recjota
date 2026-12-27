'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  cancelMaterialRequestAction,
  completeMaterialRequestAction,
  markMaterialItemAction,
  registerMaterialOnBehalfAction,
  removeMaterialFileAction,
  reviewMaterialItemAction,
  saveMaterialRequestAction,
  sendMaterialRequestAction,
} from '@/server/modules/material-requests/form-actions';

/**
 * Server Actions dos pedidos de material (ESPEC-FASE-5, FA.5; trilha A2): só repassam para
 * `src/server/modules/material-requests/form-actions.ts` (casos de uso). "Salvar rascunho" vai
 * para o detalhe do pedido; os botões do pedido e dos itens atualizam a tela (`refresh()`), também
 * quando a recusa é por o pedido ter mudado (409) ou sumido (404), para a tela mostrar como está.
 */

export type MaterialFormState = ActionResult<{ ulid: string; created: boolean }> | null;

function refreshAfter(result: ActionResult): ActionResult {
  if (result.ok || result.status === 404 || result.status === 409) {
    refresh();
  }
  return result;
}

export async function salvarPedidoMaterial(
  _previous: MaterialFormState,
  formData: FormData,
): Promise<MaterialFormState> {
  const result = await saveMaterialRequestAction(formData);
  if (result.ok && result.redirectTo !== undefined) {
    redirect(result.redirectTo);
  }
  return result;
}

export async function enviarPedidoMaterial(requestUlid: string): Promise<ActionResult> {
  return refreshAfter(await sendMaterialRequestAction(requestUlid));
}

export async function cancelarPedidoMaterial(requestUlid: string): Promise<ActionResult> {
  return refreshAfter(await cancelMaterialRequestAction(requestUlid));
}

export async function concluirPedidoMaterial(requestUlid: string): Promise<ActionResult> {
  return refreshAfter(await completeMaterialRequestAction(requestUlid));
}

export async function conferirItemMaterial(
  itemUlid: string,
  outcome: string,
  note: string | null,
): Promise<ActionResult> {
  return refreshAfter(await reviewMaterialItemAction(itemUlid, outcome, note));
}

export async function marcarItemMaterial(
  itemUlid: string,
  outcome: string,
  text: string | null,
  note: string | null,
): Promise<ActionResult> {
  return refreshAfter(await markMaterialItemAction(itemUlid, outcome, text, note));
}

export async function registrarItemEmNomeDoCliente(
  itemUlid: string,
  text: string | null,
  note: string | null,
): Promise<ActionResult> {
  return refreshAfter(await registerMaterialOnBehalfAction(itemUlid, text, note));
}

export async function removerArquivoMaterial(mediaUlid: string): Promise<ActionResult> {
  return refreshAfter(await removeMaterialFileAction(mediaUlid));
}
