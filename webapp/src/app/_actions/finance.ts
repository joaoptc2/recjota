'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import * as actions from '@/server/modules/finance/form-actions';

/**
 * Server Actions do Financeiro no painel (ESPEC-FASES-2-4, H.7; passos F4-10 e F4-11): só repassam
 * para `src/server/modules/finance/form-actions.ts` (casos de uso). As páginas ligam o ULID com
 * `.bind(null, ulid)`; os formulários usam a assinatura `(estado anterior, FormData)` do
 * `useActionState` (sempre pelo `withActionConnection`/`useConnectedActionState`), e os botões, a
 * chamada direta (sempre por `callActionSafely` ou `ActionButton`). Criar redireciona com o
 * aviso; o resto devolve a mensagem para a tela, que relê os dados (`refresh()`).
 */

export type FinanceFormState<T = undefined> = ActionResult<T> | null;

function after<T>(result: ActionResult<T>): ActionResult<T> {
  refresh();
  return result;
}

// Títulos

export async function lancarTitulo(
  _previous: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  const result = await actions.createEntryAction(formData);
  if (result.ok && result.redirectTo !== undefined) {
    redirect(result.redirectTo);
  }
  return result;
}

export async function salvarTitulo(
  entryUlid: string,
  _previous: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  return after(await actions.updateEntryAction(entryUlid, formData));
}

export async function cancelarTitulo(entryUlid: string, lockVersion: number, formData: FormData) {
  return after(await actions.cancelEntryAction(entryUlid, lockVersion, formData));
}

export async function reabrirTitulo(entryUlid: string, lockVersion: number, formData: FormData) {
  return after(await actions.reopenEntryAction(entryUlid, lockVersion, formData));
}

export async function definirVencimento(quoteInstallmentUlid: string, formData: FormData) {
  return after(await actions.setInstallmentDueDateAction(quoteInstallmentUlid, formData));
}

// Recebimento e estorno

export async function registrarRecebimento(entryUlid: string, formData: FormData) {
  return after(await actions.registerPaymentAction(entryUlid, formData));
}

export async function estornarRecebimento(paymentUlid: string, formData: FormData) {
  return after(await actions.voidPaymentAction(paymentUlid, formData));
}

// Cobrança

export async function copiarLinkDeCobranca(entryUlid: string) {
  return after(await actions.copyChargeLinkAction(entryUlid));
}

export async function cobrarNoWhatsApp(entryUlid: string) {
  return after(await actions.chargeWhatsAppAction(entryUlid));
}

export async function copiarPixDaCobranca(entryUlid: string) {
  return actions.copyChargePixAction(entryUlid);
}

export async function enviarCobrancaPorEmail(entryUlid: string) {
  return after(await actions.sendChargeEmailAction(entryUlid));
}

export async function registrarContato(entryUlid: string, formData: FormData) {
  return after(await actions.recordCollectionNoteAction(entryUlid, formData));
}

export async function pausarLembretes(entryUlid: string, formData: FormData) {
  return after(await actions.pauseRemindersAction(entryUlid, formData));
}

export async function retomarLembretes(entryUlid: string) {
  return after(await actions.resumeRemindersAction(entryUlid));
}

export async function revogarLinksDeCobranca(entryUlid: string) {
  return after(await actions.revokeChargeLinksAction(entryUlid));
}

export async function salvarContatoDeCobranca(
  clientUlid: string,
  _previous: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  return after(await actions.saveChargeProfileAction(clientUlid, formData));
}

// Notas e arquivos

export async function registrarNota(
  _previous: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  return after(await actions.registerInvoiceAction(formData));
}

export async function cancelarNota(invoiceUlid: string, formData: FormData) {
  return after(await actions.cancelInvoiceAction(invoiceUlid, formData));
}

export async function dispensarNota(entryUlid: string, formData: FormData) {
  return after(await actions.waiveInvoiceAction(entryUlid, formData));
}

export async function voltarAExigirNota(entryUlid: string) {
  return after(await actions.clearInvoiceWaiverAction(entryUlid));
}

export async function removerArquivoFinanceiro(fileUlid: string) {
  return after(await actions.removeFinanceFileAction(fileUlid));
}

export async function mostrarArquivoAoCliente(fileUlid: string, visibleToClient: boolean) {
  return after(await actions.setFinanceFileVisibilityAction(fileUlid, visibleToClient));
}

/** Depois do envio de arquivo pela rota de anexos: só relê a página. */
export async function atualizarFinanceiro() {
  refresh();
}

// Fee mensal

export async function criarFeeMensal(
  _previous: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  const result = await actions.createRecurrenceAction(formData);
  if (result.ok && result.redirectTo !== undefined) {
    redirect(result.redirectTo);
  }
  return result;
}

export async function aplicarReajuste(recurrenceUlid: string, formData: FormData) {
  return after(await actions.adjustRecurrenceAction(recurrenceUlid, formData));
}

export async function pausarFee(recurrenceUlid: string, lockVersion: number) {
  return after(await actions.pauseRecurrenceAction(recurrenceUlid, lockVersion));
}

export async function retomarFee(recurrenceUlid: string, lockVersion: number) {
  return after(await actions.resumeRecurrenceAction(recurrenceUlid, lockVersion));
}

export async function encerrarFee(recurrenceUlid: string, formData: FormData) {
  return after(await actions.endRecurrenceAction(recurrenceUlid, formData));
}

// Configurações → Financeiro

export async function cadastrarConta(
  _previous: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  return after(await actions.createAccountAction(formData));
}

export async function salvarConta(
  accountUlid: string,
  _previous: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  return after(await actions.updateAccountAction(accountUlid, formData));
}

export async function arquivarConta(accountUlid: string, lockVersion: number) {
  return after(await actions.archiveAccountAction(accountUlid, lockVersion));
}

export async function cadastrarCategoria(
  _previous: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  return after(await actions.createCategoryAction(formData));
}

export async function renomearCategoria(categoryUlid: string, formData: FormData) {
  return after(await actions.renameCategoryAction(categoryUlid, formData));
}

export async function arquivarCategoria(categoryUlid: string) {
  return after(await actions.archiveCategoryAction(categoryUlid));
}

export async function salvarChavePix(
  _previous: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  return after(await actions.savePixKeyAction(formData));
}

export async function salvarImposto(
  _previous: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  return after(await actions.saveTaxSettingsAction(formData));
}

export async function salvarLembretes(
  _previous: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  return after(await actions.saveReminderSettingsAction(formData));
}
