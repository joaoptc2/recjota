'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  commentAction,
  decideByMagicLinkAction,
  reissueLinkAction,
  revokeLinkAction,
  type SubmitPanelData,
  submitFromComposerAction,
  submitFromPostPageAction,
} from '@/server/modules/approvals/form-actions';
import type { MagicLinkDecisionData } from '@/shared/approvals-view';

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

export async function reemitirLink(
  _previous: ApprovalPanelState,
  formData: FormData,
): Promise<ActionResult<SubmitPanelData>> {
  const result = await reissueLinkAction(formData);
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
