'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  type AgencyCodeData,
  type AgencySignedData,
  cancelContractAction,
  cancelQuoteAction,
  confirmAgencySignatureAction,
  correctContractAction,
  createContractAction,
  createQuoteAction,
  discardQuoteDraftAction,
  type IssuedLinkData,
  regenerateContractPdfAction,
  regenerateQuotePdfAction,
  registerReportedAcceptanceAction,
  reissueQuoteLinkAction,
  remindSignerAction,
  replaceSignerEmailAction,
  requestAgencySignatureCodeAction,
  reviseQuoteAction,
  revokeQuoteLinkAction,
  type SavedContractData,
  type SavedDraftData,
  type SentContractData,
  type SentQuoteData,
  saveContractDraftAction,
  saveQuoteDraftAction,
  sendContractAction,
  sendQuoteAction,
} from '@/server/modules/commercial/agency-screen-actions';

/**
 * Server Actions das telas da agência do orçamento e do contrato (ESPEC-FASES-2-4, G.2.2, G.2.4
 * e G.6; passo C10b): só repassam para `agency-screen-actions.ts` (casos de uso do C5/C7). As
 * páginas ligam o ULID por `.bind`; os botões e o editor chamam pelo `callActionSafely` (ou
 * `ActionButton`), os formulários pelo `useConnectedActionState`. Criar, revisar, gerar contrato e
 * corrigir redirecionam ao editor; o resto devolve a mensagem e a página relê os dados.
 */

type State<T = undefined> = ActionResult<T> | null;

function go(result: ActionResult<unknown>): void {
  if (result.ok && result.redirectTo !== undefined) {
    redirect(result.redirectTo);
  }
}

/**
 * Relê a página só quando a ação falhou. Usado nas ações que devolvem um link de uso único
 * ("Orçamento enviado" com "Abrir WhatsApp"; "Assinar pela RecJota" com o link do contratante):
 * no sucesso, reler a página trocava o editor pelo aviso "Esta versão já foi enviada" (ou tirava
 * "Assinar pela RecJota" da tela) e o painel com o link sumia antes de a pessoa tocar nele — o link
 * só volta essa vez (achado do e2e do C13). O painel tem "Abrir a página do orçamento" ou
 * "Atualizar a página" para ver o resto já atualizado.
 */
function refreshUnlessOk(result: ActionResult<unknown>): void {
  if (!result.ok) {
    refresh();
  }
}

// ---------------------------------------------------------------------------
// Orçamento

export async function criarOrcamento(_previous: State, formData: FormData): Promise<State> {
  const result = await createQuoteAction(formData);
  go(result);
  return result;
}

export async function salvarRascunhoDoOrcamento(
  quoteUlid: string,
  input: unknown,
): Promise<ActionResult<SavedDraftData>> {
  const result = await saveQuoteDraftAction(quoteUlid, input);
  refresh();
  return result;
}

export async function enviarOrcamento(
  quoteUlid: string,
  input: unknown,
): Promise<ActionResult<SentQuoteData>> {
  const result = await sendQuoteAction(quoteUlid, input);
  refreshUnlessOk(result);
  return result;
}

export async function criarNovaVersao(quoteUlid: string): Promise<ActionResult> {
  const result = await reviseQuoteAction(quoteUlid);
  go(result);
  return result;
}

export async function descartarRascunho(versionUlid: string, lockVersion: number) {
  const result = await discardQuoteDraftAction(versionUlid, lockVersion);
  go(result);
  refresh();
  return result;
}

export async function cancelarOrcamento(
  quoteUlid: string,
  expectedStatus: string,
  _previous: State,
  formData: FormData,
): Promise<State> {
  const result = await cancelQuoteAction(quoteUlid, expectedStatus, formData);
  refresh();
  return result;
}

export async function reenviarLinkDoOrcamento(
  linkUlid: string,
): Promise<ActionResult<IssuedLinkData>> {
  const result = await reissueQuoteLinkAction(linkUlid);
  refresh();
  return result;
}

export async function revogarLinkDoOrcamento(linkUlid: string): Promise<ActionResult> {
  const result = await revokeQuoteLinkAction(linkUlid);
  refresh();
  return result;
}

export async function registrarAceiteInformado(
  quoteUlid: string,
  versionUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const result = await registerReportedAcceptanceAction(quoteUlid, versionUlid, formData);
  refresh();
  return result;
}

export async function gerarPdfDoOrcamentoDeNovo(
  quoteUlid: string,
  version: number,
): Promise<ActionResult> {
  const result = await regenerateQuotePdfAction(quoteUlid, version);
  refresh();
  return result;
}

// ---------------------------------------------------------------------------
// Contrato

export async function gerarContrato(quoteUlid: string): Promise<ActionResult> {
  const result = await createContractAction(quoteUlid);
  go(result);
  return result;
}

export async function salvarRascunhoDoContrato(
  contractUlid: string,
  input: unknown,
): Promise<ActionResult<SavedContractData>> {
  const result = await saveContractDraftAction(contractUlid, input);
  refresh();
  return result;
}

export async function enviarContratoParaAssinatura(
  contractUlid: string,
  input: unknown,
): Promise<ActionResult<SentContractData>> {
  const result = await sendContractAction(contractUlid, input);
  go(result);
  return result;
}

export async function corrigirContrato(
  contractUlid: string,
  lockVersion: number,
  _previous: State,
  formData: FormData,
): Promise<State> {
  const result = await correctContractAction(contractUlid, lockVersion, formData);
  go(result);
  return result;
}

export async function cancelarContrato(
  contractUlid: string,
  _previous: State,
  formData: FormData,
): Promise<State> {
  const result = await cancelContractAction(contractUlid, formData);
  refresh();
  return result;
}

export async function trocarEmailDoSignatario(
  signerUlid: string,
  _previous: State,
  formData: FormData,
): Promise<State> {
  const result = await replaceSignerEmailAction(signerUlid, formData);
  refresh();
  // O formulário mostra só a mensagem (o link novo vai por e-mail ao signatário).
  return result.ok ? { ok: true, message: result.message } : result;
}

export async function lembrarSignatario(signerUlid: string): Promise<ActionResult<IssuedLinkData>> {
  const result = await remindSignerAction(signerUlid);
  refresh();
  return result;
}

export async function pedirCodigoDaAgencia(
  contractUlid: string,
): Promise<ActionResult<AgencyCodeData>> {
  return requestAgencySignatureCodeAction(contractUlid);
}

export async function confirmarAssinaturaDaAgencia(
  contractUlid: string,
  formData: FormData,
): Promise<ActionResult<AgencySignedData>> {
  const result = await confirmAgencySignatureAction(contractUlid, formData);
  refreshUnlessOk(result);
  return result;
}

export async function gerarPdfDoContratoDeNovo(
  contractUlid: string,
  kind: 'enviado' | 'assinado',
): Promise<ActionResult> {
  const result = await regenerateContractPdfAction(contractUlid, kind);
  refresh();
  return result;
}
