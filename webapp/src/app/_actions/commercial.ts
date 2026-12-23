'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  archiveCatalogItemAction,
  convertLeadAction,
  createCatalogItemAction,
  createLeadAction,
  eraseLeadAction,
  markLeadLostAction,
  reopenLeadAction,
  requestLeadConversionAction,
  saveCommercialSettingsAction,
  saveDefaultConditionsAction,
  seedSuggestedCatalogAction,
  updateCatalogItemAction,
  updateLeadAction,
} from '@/server/modules/commercial/form-actions';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';

/**
 * Server Actions do Comercial no painel (ESPEC-FASES-2-4, G.5.2 e G.6; passo C10a): só repassam
 * para `src/server/modules/commercial/form-actions.ts` (casos de uso). As páginas ligam o ULID com
 * `.bind(null, ulid)`; os formulários usam a assinatura `(estado anterior, FormData)` do
 * `useActionState` (sempre pelo `withActionConnection`), e os botões, a chamada direta (sempre por
 * `callActionSafely` ou `ActionButton` no cliente). Criar e excluir redirecionam com o aviso; o
 * resto devolve a mensagem para a tela, que relê os dados (`refresh()`).
 */

export type CommercialFormState<T = undefined> = ActionResult<T> | null;

// ---------------------------------------------------------------------------
// Configurações → Comercial

export async function salvarDadosDaContratada(
  _previous: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const result = await saveCommercialSettingsAction(formData);
  refresh();
  return result;
}

export async function salvarCondicoesPadrao(
  _previous: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const result = await saveDefaultConditionsAction(formData);
  refresh();
  return result;
}

// ---------------------------------------------------------------------------
// Catálogo

export async function cadastrarServico(
  _previous: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const result = await createCatalogItemAction(formData);
  if (result.ok) {
    redirect(result.redirectTo ?? COMMERCIAL_ROUTES.hub({ aba: 'catalogo' }));
  }
  return result;
}

export async function salvarServico(
  itemUlid: string,
  _previous: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const result = await updateCatalogItemAction(itemUlid, formData);
  refresh();
  return result;
}

export async function arquivarServico(itemUlid: string, lockVersion: number) {
  const result = await archiveCatalogItemAction(itemUlid, lockVersion);
  if (result.ok) {
    redirect(result.redirectTo ?? COMMERCIAL_ROUTES.hub({ aba: 'catalogo' }));
  }
  return result;
}

export async function usarCatalogoSugerido() {
  const result = await seedSuggestedCatalogAction();
  refresh();
  return result;
}

// ---------------------------------------------------------------------------
// Contatos

export async function cadastrarContato(
  _previous: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const result = await createLeadAction(formData);
  if (result.ok) {
    redirect(result.redirectTo ?? COMMERCIAL_ROUTES.hub({ aba: 'contatos' }));
  }
  return result;
}

export async function salvarContato(
  leadUlid: string,
  _previous: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const result = await updateLeadAction(leadUlid, formData);
  refresh();
  return result;
}

export async function marcarContatoPerdido(
  leadUlid: string,
  _previous: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const result = await markLeadLostAction(leadUlid, formData);
  refresh();
  return result;
}

export async function reabrirContato(leadUlid: string, lockVersion: number) {
  const result = await reopenLeadAction(leadUlid, lockVersion);
  refresh();
  return result;
}

export async function pedirCadastroDoCliente(leadUlid: string) {
  return requestLeadConversionAction(leadUlid);
}

export async function converterContato(
  leadUlid: string,
  _previous: CommercialFormState<{ clientUlid: string; clientName: string }>,
  formData: FormData,
): Promise<CommercialFormState<{ clientUlid: string; clientName: string }>> {
  const result = await convertLeadAction(leadUlid, formData);
  refresh();
  return result;
}

export async function excluirContato(
  leadUlid: string,
  _previous: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const result = await eraseLeadAction(leadUlid, formData);
  if (result.ok) {
    redirect(result.redirectTo ?? COMMERCIAL_ROUTES.hub({ aba: 'contatos' }));
  }
  return result;
}
