'use server';

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  approveAllAction,
  commentAction,
  commentDoneAction,
  decideByMagicLinkAction,
  decideFromQueueAction,
  issuePersonLinkAction,
  magicLinkCommentAction,
  reissueLinkAction,
  removeApprovalGuestAction,
  revisionRoundAction,
  revokeLinkAction,
  type SubmitPanelData,
  saveApprovalGuestAction,
  setMemberApprovalRoleAction,
  submitFromComposerAction,
  submitFromPostPageAction,
  submitFromQueueAction,
} from '@/server/modules/approvals/form-actions';
import type { MagicLinkCommentData, MagicLinkDecisionData } from '@/shared/approvals-view';

/**
 * Server Actions de aprovação: só repassam para
 * `src/server/modules/approvals/form-actions.ts` (casos de uso). A decisão
 * pelo link não relê a página (cada leitura da tela conta um uso do link e
 * uma das 10 requisições da hora): a tela decidida sai do próprio retorno.
 * As da página do post chamam `refresh()` no sucesso.
 */

export type MagicLinkDecisionState = ActionResult<MagicLinkDecisionData> | null;

export async function decidirPorLink(
  token: string,
  _previous: MagicLinkDecisionState,
  formData: FormData,
): Promise<ActionResult<MagicLinkDecisionData>> {
  return decideByMagicLinkAction(token, formData);
}

export type ComposerSubmitState = ActionResult | null;

/** "Enviar para aprovação" do composer: salva, envia e leva à página do post. */
export async function enviarParaAprovacao(
  _previous: ComposerSubmitState,
  formData: FormData,
): Promise<ActionResult> {
  const result = await submitFromComposerAction(formData);
  if (result.ok && result.redirectTo) {
    revalidatePath('/painel/posts/[ulid]/editar', 'page');
    redirect(result.redirectTo);
  }
  return result;
}

export type ApprovalPanelState = ActionResult<SubmitPanelData> | null;

/** "Enviar para aprovação", "Reenviar link" e "Gerar link" da página do post. */
export async function enviarPelaPagina(
  _previous: ApprovalPanelState,
  formData: FormData,
): Promise<ActionResult<SubmitPanelData>> {
  const result = await submitFromPostPageAction(formData);
  if (result.ok || result.status === 409) {
    refresh();
  }
  return result;
}

/** "Revogar" um link da seção "Aprovação" (ULID ligado ao botão). */
export async function revogarLink(linkUlid: string): Promise<ActionResult> {
  const result = await revokeLinkAction(linkUlid);
  refresh();
  return result;
}

/** "Reemitir" um link da seção "Aprovação" (ULID ligado ao botão): devolve o link novo. */
export async function reemitirLink(linkUlid: string): Promise<ActionResult<SubmitPanelData>> {
  const result = await reissueLinkAction(linkUlid);
  if (result.ok) {
    refresh();
  }
  return result;
}

export type CommentState = ActionResult | null;

export async function comentarNoPost(
  _previous: CommentState,
  formData: FormData,
): Promise<ActionResult> {
  const result = await commentAction(formData);
  if (result.ok) {
    refresh();
  }
  return result;
}

// ---------------------------------------------------------------------------
// Fila de aprovação (painel e portal, passo D2)

export type QueueSendState = ActionResult<SubmitPanelData> | null;

/** Envio pelo cartão da fila da agência: devolve os links emitidos (o token só existe agora). */
export async function enviarPelaFila(
  _previous: QueueSendState,
  formData: FormData,
): Promise<ActionResult<SubmitPanelData>> {
  const result = await submitFromQueueAction(formData);
  if (result.ok || result.status === 409) {
    refresh();
  }
  return result;
}

export type QueueDecisionState = ActionResult | null;

/** Decisão no cartão da fila (Aprovar, Solicitar ajustes, Reprovar), canal `portal`. */
export async function decidirNaFila(
  _previous: QueueDecisionState,
  formData: FormData,
): Promise<ActionResult> {
  const result = await decideFromQueueAction(formData);
  // No sucesso e quando a situação mudou por fora (409), a fila volta relida.
  if (result.ok || result.status === 409) {
    refresh();
  }
  return result;
}

/** "Aprovar todos" do portal: os posts e versões que a lista mostrava. */
export async function aprovarTodos(
  _previous: QueueDecisionState,
  formData: FormData,
): Promise<ActionResult> {
  const result = await approveAllAction(formData);
  refresh();
  return result;
}

// ---------------------------------------------------------------------------
// Pessoas da aprovação (ESPEC-FASE-5, trilha A1)

/** "Gerar link para {pessoa}" na página do post: devolve o link novo (o token só existe agora). */
export async function gerarLinkParaPessoa(
  postUlid: string,
  personUlid: string,
  expectedVersion: number,
): Promise<ActionResult<SubmitPanelData>> {
  const result = await issuePersonLinkAction(postUlid, personUlid, expectedVersion);
  if (result.ok || result.status === 409) {
    refresh();
  }
  return result;
}

export type ApprovalPeopleFormState = ActionResult | null;

/** "Mudar papel" de uma pessoa com conta na seção "Pessoas da aprovação" da página do cliente. */
export async function mudarPapelNaAprovacao(
  clientUlid: string,
  userUlid: string,
  _previous: ApprovalPeopleFormState,
  formData: FormData,
): Promise<ActionResult> {
  const result = await setMemberApprovalRoleAction(clientUlid, userUlid, formData);
  if (result.ok) {
    refresh();
  }
  return result;
}

/** "Adicionar pessoa sem conta" e a edição dela (`guestUlid` nulo cadastra). */
export async function salvarPessoaSemConta(
  clientUlid: string,
  guestUlid: string | null,
  _previous: ApprovalPeopleFormState,
  formData: FormData,
): Promise<ActionResult> {
  const result = await saveApprovalGuestAction(clientUlid, guestUlid, formData);
  if (result.ok) {
    refresh();
  }
  return result;
}

/** "Remover" uma pessoa sem conta (o diálogo confirma antes). */
export async function removerPessoaSemConta(guestUlid: string): Promise<ActionResult> {
  const result = await removeApprovalGuestAction(guestUlid);
  refresh();
  return result;
}

// ---------------------------------------------------------------------------
// Revisão de vídeo (ESPEC-FASE-5, trilha V)

export type MagicLinkCommentState = ActionResult<MagicLinkCommentData> | null;

/**
 * "Comentar neste momento" pelo link mágico: não relê a página (a leitura da tela gasta uso do
 * link); a conversa nova vem no próprio retorno.
 */
export async function comentarPorLink(
  token: string,
  _previous: MagicLinkCommentState,
  formData: FormData,
): Promise<ActionResult<MagicLinkCommentData>> {
  return magicLinkCommentAction(token, formData);
}

/** "Marcar como feito" / "Desfazer feito" (post e comentário ligados ao botão). */
export async function marcarComoFeito(
  postUlid: string,
  commentUlid: string,
  done: boolean,
): Promise<ActionResult> {
  const result = await commentDoneAction(postUlid, commentUlid, done);
  if (result.ok) {
    refresh();
  }
  return result;
}

export type RevisionRoundState = ActionResult | null;

/** "Não contar esta rodada" / "Contar esta rodada de novo" (post ligado ao formulário). */
export async function naoContarRodada(
  postUlid: string,
  _previous: RevisionRoundState,
  formData: FormData,
): Promise<ActionResult> {
  const result = await revisionRoundAction(postUlid, formData);
  if (result.ok) {
    refresh();
  }
  return result;
}
