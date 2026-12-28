'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  addItemsFromLibraryAction,
  billLegacyExtrasAction,
  closeGalleryAction,
  createGalleryAction,
  deleteGalleryAction,
  extendSelectionDeadlineAction,
  issueReviewerLinkAction,
  lightroomNamesAction,
  previewGalleryRetentionAction,
  publishGalleryAction,
  purgeGalleryMediaAction,
  reactivateGalleryAction,
  registerSelectionAction,
  releaseDownloadsAction,
  removeGalleryItemsAction,
  removeGalleryReviewerAction,
  reopenSelectionAction,
  replyToCommentAction,
  requestGalleryZipAction,
  resolveCommentAction,
  revealGalleryPinAction,
  reviewerLinkAction,
  reviewerWhatsAppAction,
  revokeReviewerLinkAction,
  saveAgencyWatermarkDefaultAction,
  saveExtrasBillingAction,
  saveGalleryRetentionAction,
  saveGalleryReviewerAction,
  saveGalleryWatermarkAction,
  setExternalFinalUrlAction,
  setGalleryPinAction,
  setItemFinalAction,
  setItemHighlightAction,
  setRetentionHoldAction,
  unlockReviewerLinkAction,
  updateGallerySettingsAction,
} from '@/server/modules/galleries/form-actions';
import {
  commentOnItemAction,
  requestZipAction,
  setSelectedAction,
  setSuggestedAction,
  submitSelectionAction,
} from '@/server/modules/galleries/link-actions';
import { GALLERY_ROUTES } from '@/shared/galleries-view';

/**
 * Relê a página depois de mudar algo (`refresh()` do Next: a tela mostra a situação nova sem
 * recarregar e sem perder o formulário aberto); as leituras (copiar link, WhatsApp, Lightroom,
 * Ver PIN) não releem.
 *
 * Server Actions das galerias no painel (ESPEC-FASES-2-4, F.5.1): só repassam para
 * `src/server/modules/galleries/form-actions.ts` (casos de uso). As páginas ligam o ULID com
 * `.bind(null, ulid)`; os formulários usam a assinatura `(estado anterior, FormData)` do
 * `useActionState`, e os botões, a chamada direta (sempre por `callActionSafely` ou
 * `ActionButton` no cliente). Criar e excluir redirecionam com o aviso; o resto devolve a
 * mensagem para a tela, que relê os dados (`router.refresh()` ou a revalidação da ação).
 */

export type GalleryFormState<T = undefined> = ActionResult<T> | null;

export async function criarGaleria(
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await createGalleryAction(formData);
  if (result.ok) {
    redirect(result.redirectTo ?? GALLERY_ROUTES.list());
  }
  return result;
}

export async function salvarConfiguracoesGaleria(
  galleryUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await updateGallerySettingsAction(galleryUlid, formData);
  refresh();
  return result;
}

export async function salvarMarcaDaguaGaleria(
  galleryUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await saveGalleryWatermarkAction(galleryUlid, formData);
  refresh();
  return result;
}

export async function salvarMarcaDaguaPadrao(
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await saveAgencyWatermarkDefaultAction(formData);
  refresh();
  return result;
}

export async function adicionarDaBiblioteca(galleryUlid: string, formData: FormData) {
  const result = await addItemsFromLibraryAction(galleryUlid, formData);
  refresh();
  return result;
}

export async function tirarDaGaleria(galleryUlid: string, itemUlids: string[]) {
  const result = await removeGalleryItemsAction(galleryUlid, itemUlids);
  refresh();
  return result;
}

export async function destacarFoto(itemUlid: string, highlighted: boolean) {
  const result = await setItemHighlightAction(itemUlid, highlighted);
  refresh();
  return result;
}

export async function salvarPessoaDaGaleria(
  galleryUlid: string,
  _previous: GalleryFormState<{ url: string | null; reviewerUlid: string }>,
  formData: FormData,
) {
  const result = await saveGalleryReviewerAction(galleryUlid, formData);
  refresh();
  return result;
}

export async function gerarLinkNovo(reviewerUlid: string, sendEmail: boolean) {
  const result = await issueReviewerLinkAction(reviewerUlid, sendEmail);
  refresh();
  return result;
}

export async function copiarLinkDaPessoa(reviewerUlid: string) {
  return reviewerLinkAction(reviewerUlid);
}

export async function whatsAppDaPessoa(reviewerUlid: string) {
  return reviewerWhatsAppAction(reviewerUlid);
}

export async function desativarLink(reviewerUlid: string) {
  const result = await revokeReviewerLinkAction(reviewerUlid);
  refresh();
  return result;
}

export async function desbloquearLink(reviewerUlid: string) {
  const result = await unlockReviewerLinkAction(reviewerUlid);
  refresh();
  return result;
}

export async function removerPessoaDaGaleria(reviewerUlid: string) {
  const result = await removeGalleryReviewerAction(reviewerUlid);
  refresh();
  return result;
}

export async function protegerComPin(galleryUlid: string, enabled: boolean) {
  const result = await setGalleryPinAction(galleryUlid, enabled);
  refresh();
  return result;
}

export async function verPin(galleryUlid: string) {
  return revealGalleryPinAction(galleryUlid);
}

export async function publicarGaleria(galleryUlid: string, notifyByEmail: boolean) {
  const result = await publishGalleryAction(galleryUlid, notifyByEmail);
  refresh();
  return result;
}

export async function encerrarGaleria(galleryUlid: string) {
  const result = await closeGalleryAction(galleryUlid);
  refresh();
  return result;
}

export async function reativarGaleria(
  galleryUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await reactivateGalleryAction(galleryUlid, formData);
  refresh();
  return result;
}

export async function excluirGaleria(
  galleryUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await deleteGalleryAction(galleryUlid, formData);
  if (result.ok) {
    redirect(result.redirectTo ?? GALLERY_ROUTES.list());
  }
  return result;
}

/**
 * "Prorrogar prazo" (ESPEC-FASE-5, G5-D8): o mesmo link volta a abrir. Sem `refresh()` aqui: o
 * diálogo recarrega a página depois de mostrar o aviso (`ExtendDeadlineDialog`).
 */
export async function prorrogarPrazo(
  galleryUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  return extendSelectionDeadlineAction(galleryUlid, formData);
}

export async function reabrirSelecao(
  galleryUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await reopenSelectionAction(galleryUlid, formData);
  refresh();
  return result;
}

export async function registrarEscolhaPelaAgencia(
  galleryUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await registerSelectionAction(galleryUlid, formData);
  refresh();
  return result;
}

/** "Lançar cobrança no financeiro" (escolha antiga com extras e sem título). */
export async function lancarCobrancaDasExtras(submissionUlid: string) {
  const result = await billLegacyExtrasAction(submissionUlid);
  refresh();
  return result;
}

export async function nomesParaLightroom(galleryUlid: string) {
  return lightroomNamesAction(galleryUlid);
}

export async function responderAjuste(
  itemUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await replyToCommentAction(itemUlid, formData);
  refresh();
  return result;
}

export async function marcarAjuste(commentUlid: string, resolved: boolean) {
  const result = await resolveCommentAction(commentUlid, resolved);
  refresh();
  return result;
}

export async function liberarDownload(
  galleryUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await releaseDownloadsAction(galleryUlid, formData);
  refresh();
  return result;
}

export async function trocarEditada(itemUlid: string, assetUlid: string | null) {
  const result = await setItemFinalAction(itemUlid, assetUlid);
  refresh();
  return result;
}

export async function salvarLinkFinal(
  itemUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await setExternalFinalUrlAction(itemUlid, formData);
  refresh();
  return result;
}

export async function prepararZip(galleryUlid: string) {
  const result = await requestGalleryZipAction(galleryUlid);
  refresh();
  return result;
}

// ---------------------------------------------------------------------------
// Portal (F.2.4): a mesma tela de escolha do link, com a sessão do usuário do cliente. A página
// liga o ULID da galeria com `.bind(null, ulid)`; quem decide e quem sugere vem da policy.

const portal = (galleryUlid: string) => ({ kind: 'portal' as const, galleryUlid });

export async function marcarFotoNoPortal(
  galleryUlid: string,
  _previous: GalleryFormState<unknown>,
  formData: FormData,
) {
  return setSelectedAction(portal(galleryUlid), formData);
}

export async function sugerirFotoNoPortal(
  galleryUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
) {
  return setSuggestedAction(portal(galleryUlid), formData);
}

export async function pedirAjusteNoPortal(
  galleryUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
) {
  return commentOnItemAction(portal(galleryUlid), formData);
}

export async function enviarEscolhaNoPortal(
  galleryUlid: string,
  _previous: GalleryFormState<unknown>,
  formData: FormData,
) {
  return submitSelectionAction(portal(galleryUlid), formData);
}

export async function baixarTodasNoPortal(galleryUlid: string) {
  return requestZipAction(portal(galleryUlid));
}

// ---------------------------------------------------------------------------
// Tempo de guarda e extras pelo financeiro (ESPEC-FASE-5, G.4)

/** Prévia do tempo de guarda (lê, não grava; não relê a página). */
export async function previaTempoDeGuarda(formData: FormData) {
  return previewGalleryRetentionAction(formData);
}

export async function salvarTempoDeGuarda(
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await saveGalleryRetentionAction(formData);
  refresh();
  return result;
}

export async function salvarVencimentoDasExtras(
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await saveExtrasBillingAction(formData);
  refresh();
  return result;
}

/** "Guardar até eu excluir" (ligar ou desligar). */
export async function guardarAteEuExcluir(galleryUlid: string, hold: boolean) {
  const result = await setRetentionHoldAction(galleryUlid, hold);
  refresh();
  return result;
}

export async function apagarFotosAgora(
  galleryUlid: string,
  _previous: GalleryFormState,
  formData: FormData,
): Promise<GalleryFormState> {
  const result = await purgeGalleryMediaAction(galleryUlid, formData);
  refresh();
  return result;
}
