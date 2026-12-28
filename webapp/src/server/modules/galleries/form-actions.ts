import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import { type ActionResult, actionFailure, formFields, formText } from '@/server/lib/action-result';
import { ValidationError } from '@/server/lib/errors';
import { billLegacyGalleryExtras } from '@/server/modules/finance/from-gallery';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { withPanelNotice } from '@/shared/panel-notices';
import {
  filenameStem,
  GALLERY_MESSAGES,
  parsePastedSelection,
  whatsAppGalleryUrl,
} from '@/shared/rules/galleries';
import {
  GALLERY_ACTION_FIELDS,
  GALLERY_FORM_FIELDS,
  WATERMARK_FORM_NAMES,
} from '@/shared/schemas/galleries';
import { createGallery } from './actions/create';
import { addItemsFromLibrary, removeGalleryItems, setItemHighlight } from './actions/items';
import {
  closeGallery,
  deleteGallery,
  extendSelectionDeadline,
  reactivateGallery,
} from './actions/lifecycle';
import { revealGalleryPin, setGalleryPin } from './actions/pin';
import { publishGallery } from './actions/publish';
import { releaseDownloads, setExternalFinalUrl, setItemFinal } from './actions/release';
import {
  registerSelectionOnBehalf,
  reopenSelection,
  replyToGalleryComment,
  resolveGalleryComment,
} from './actions/review';
import {
  getReviewerLink,
  issueReviewerLink,
  removeGalleryReviewer,
  revokeReviewerLink,
  saveGalleryReviewer,
  unlockReviewerLink,
} from './actions/reviewers';
import { saveGalleryWatermark, updateGallerySettings } from './actions/settings';
import { clientTimeZone } from './actions/shared';
import { requestGalleryZip } from './downloads';
import { getLightroomNames } from './export';
import { galleryPasteCandidates } from './queries';
import { assertClientActive, findReviewerByUlid } from './records';
import {
  previewGalleryRetention,
  purgeGalleryMedia,
  saveExtrasBilling,
  saveGalleryRetention,
  setGalleryRetentionHold,
} from './retention';
import { saveAgencyWatermarkDefault } from './watermark-settings';

/**
 * Funções prontas para as Server Actions da agência nas galerias (`src/app/_actions/galleries.ts`):
 * leem o `FormData` (ou os argumentos já ligados por `.bind`), chamam o caso de uso com o contexto
 * da requisição e devolvem `ActionResult` com a mensagem da tela (o erro de domínio vira a mensagem
 * dele; os campos digitados voltam no erro). Nenhuma regra de negócio aqui: só tradução de
 * formulário. O link pessoal (token) só sai pelas funções de copiar e de WhatsApp, a quem pode
 * compartilhar (`share`), e nunca vai para o log.
 */

const F = GALLERY_FORM_FIELDS;

/** Campos do formulário da galeria (criar e configurar). */
export const GALLERY_FORM_NAMES = Object.freeze([
  F.clientUlid,
  F.title,
  F.mode,
  F.sessionDate,
  F.includedCount,
  F.allowExtras,
  F.extraPrice,
  F.dueLocal,
  F.package,
  F.expiresOn,
  F.containsPatients,
  F.message,
  F.lockVersion,
]);

/** Campos da marca d'água e dos outros formulários (compartilhados com a tela). */
export { GALLERY_ACTION_FIELDS, WATERMARK_FORM_NAMES };

const A = GALLERY_ACTION_FIELDS;
const W = WATERMARK_FORM_NAMES;

function values(fields: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(fields)) {
    out[name] = value ?? '';
  }
  return out;
}

function success<T = undefined>(message: string, data?: T): ActionResult<T> {
  return data === undefined ? { ok: true, message } : { ok: true, message, data };
}

// ---------------------------------------------------------------------------
// Criar, configurar e marca d'água

/** "Criar galeria": no sucesso, a galeria nova com o aviso "Galeria criada. Agora envie as fotos." */
export async function createGalleryAction(formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, GALLERY_FORM_NAMES);
  try {
    const ctx = await getRequestContext();
    const { gallery } = await createGallery(ctx, fields);
    return {
      ok: true,
      redirectTo: withPanelNotice(GALLERY_ROUTES.show(gallery.ulid), 'galeria-criada'),
    };
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** Aba "Configurações": o formulário inteiro com a versão lida (trava otimista). */
export async function updateGallerySettingsAction(
  galleryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, GALLERY_FORM_NAMES);
  try {
    const ctx = await getRequestContext();
    const result = await updateGallerySettings(ctx, { ...fields, galleryUlid });
    return success(result.message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

function watermarkInput(formData: FormData) {
  const percent = formText(formData, W.opacity);
  const numeric = percent === undefined || percent.trim() === '' ? Number.NaN : Number(percent);
  return {
    kind: formText(formData, W.kind),
    text: formText(formData, W.text) ?? null,
    logoSha256: formText(formData, W.logoSha256) ?? null,
    // O controle mostra percentual (10–60); a marca guarda a fração (0,10–0,60).
    opacity: Number.isFinite(numeric) ? numeric / 100 : (percent ?? ''),
    size: formText(formData, W.size) ?? '',
  };
}

function watermarkValues(formData: FormData): Record<string, string> {
  return values(formFields(formData, Object.values(W)));
}

/** "Salvar marca d'água" de uma galeria (as provas são refeitas no worker). */
export async function saveGalleryWatermarkAction(
  galleryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await saveGalleryWatermark(ctx, {
      galleryUlid,
      watermark: watermarkInput(formData),
      watermarkOnGrid: formText(formData, W.onGrid),
      lockVersion: formText(formData, W.lockVersion),
    });
    return success(result.message);
  } catch (error) {
    return actionFailure(error, { values: watermarkValues(formData) });
  }
}

/** "Salvar marca d'água padrão" (Configurações › Galerias). */
export async function saveAgencyWatermarkDefaultAction(formData: FormData): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await saveAgencyWatermarkDefault(ctx, { watermark: watermarkInput(formData) });
    return success(result.message);
  } catch (error) {
    return actionFailure(error, { values: watermarkValues(formData) });
  }
}

// ---------------------------------------------------------------------------
// Fotos

/** "Adicionar da biblioteca": as mídias escolhidas entram na galeria. */
export async function addItemsFromLibraryAction(
  galleryUlid: string,
  formData: FormData,
): Promise<ActionResult<{ added: number }>> {
  try {
    const ctx = await getRequestContext();
    const result = await addItemsFromLibrary(ctx, {
      galleryUlid,
      assetUlids: formData.getAll(A.assetUlids).filter((v) => typeof v === 'string'),
    });
    return success(result.message, { added: result.added });
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Tirar da galeria" (a foto continua na biblioteca). */
export async function removeGalleryItemsAction(
  galleryUlid: string,
  itemUlids: readonly string[],
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await removeGalleryItems(ctx, { galleryUlid, itemUlids: [...itemUlids] });
    return success(result.message);
  } catch (error) {
    return actionFailure(error);
  }
}

/** "☆ Destacar" / "★ Destaque" (o botão alterna). */
export async function setItemHighlightAction(
  itemUlid: string,
  highlighted: boolean,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await setItemHighlight(ctx, { itemUlid, highlighted });
    return success(result.message);
  } catch (error) {
    return actionFailure(error);
  }
}

// ---------------------------------------------------------------------------
// Pessoas, links e PIN

/** "Adicionar pessoa" / "Salvar" (com a galeria publicada, o link novo volta para a tela). */
export async function saveGalleryReviewerAction(
  galleryUlid: string,
  formData: FormData,
): Promise<ActionResult<{ url: string | null; reviewerUlid: string }>> {
  const fields = formFields(formData, [A.reviewerUlid, A.name, A.email, A.phone, A.role]);
  try {
    const ctx = await getRequestContext();
    const result = await saveGalleryReviewer(ctx, { ...fields, galleryUlid });
    return success(result.message, {
      url: fields.reviewerUlid ? null : result.url,
      reviewerUlid: result.reviewer.ulid,
    });
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Gerar link novo" (e o convite por e-mail, se pedido): o link volta uma vez para a tela. */
export async function issueReviewerLinkAction(
  reviewerUlid: string,
  sendEmail: boolean,
): Promise<ActionResult<{ url: string }>> {
  try {
    const ctx = await getRequestContext();
    const result = await issueReviewerLink(ctx, { reviewerUlid, sendEmail });
    return success(result.emailFailed ? GALLERY_MESSAGES.linkEmailFailed : result.message, {
      url: result.url,
    });
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Copiar link": o link atual da pessoa (sem link ativo, a recusa diz o que fazer). */
export async function reviewerLinkAction(
  reviewerUlid: string,
): Promise<ActionResult<{ text: string }>> {
  try {
    const ctx = await getRequestContext();
    const url = await getReviewerLink(ctx, reviewerUlid);
    if (url === null) {
      return {
        ok: false,
        message:
          'Esta pessoa está sem link ativo. Use "Gerar link novo" para criar um e mande de novo.',
        errors: {},
        status: 409,
      };
    }
    return success('Link copiado. Mande só para esta pessoa.', { text: url });
  } catch (error) {
    return actionFailure(error);
  }
}

/**
 * "Enviar pelo WhatsApp" / "Lembrar pelo WhatsApp": o `wa.me` com a mensagem pronta (o link
 * da pessoa, o pacote, o prazo e, com PIN, o aviso de que ele vai em outra mensagem; nunca o PIN).
 */
export async function reviewerWhatsAppAction(
  reviewerUlid: string,
): Promise<ActionResult<{ href: string }>> {
  try {
    const ctx = await getRequestContext();
    const url = await getReviewerLink(ctx, reviewerUlid);
    if (url === null) {
      return {
        ok: false,
        message:
          'Esta pessoa está sem link ativo. Use "Gerar link novo" para criar um e mande de novo.',
        errors: {},
        status: 409,
      };
    }
    const { reviewer, gallery } = await findReviewerByUlid(reviewerUlid);
    const client = await assertClientActive(getDb(), gallery.clientId);
    const href = whatsAppGalleryUrl(reviewer.phone, {
      name: reviewer.name,
      url,
      mode: gallery.mode,
      sessionDate: gallery.sessionDate,
      includedCount: gallery.includedCount,
      allowExtras: gallery.allowExtras,
      extraPriceCents: gallery.extraPriceCents,
      selectionDueAt: gallery.selectionDueAt,
      timeZone: clientTimeZone(client),
      hasPin: gallery.pinEncrypted !== null,
      agencyName: (await getAgencyBranding()).name,
    });
    return success('', { href });
  } catch (error) {
    return actionFailure(error);
  }
}

export async function revokeReviewerLinkAction(reviewerUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    return success((await revokeReviewerLink(ctx, { reviewerUlid })).message);
  } catch (error) {
    return actionFailure(error);
  }
}

export async function unlockReviewerLinkAction(reviewerUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    return success((await unlockReviewerLink(ctx, { reviewerUlid })).message);
  } catch (error) {
    return actionFailure(error);
  }
}

export async function removeGalleryReviewerAction(reviewerUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    return success((await removeGalleryReviewer(ctx, { reviewerUlid })).message);
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Proteger com PIN" / "Gerar outro PIN" / "Desligar PIN": o PIN novo aparece na mensagem. */
export async function setGalleryPinAction(
  galleryUlid: string,
  enabled: boolean,
): Promise<ActionResult<{ pin: string | null }>> {
  try {
    const ctx = await getRequestContext();
    const result = await setGalleryPin(ctx, { galleryUlid, enabled });
    return success(result.message, { pin: result.pin });
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Ver PIN" (auditado sem o valor): o PIN volta só para quem pediu, na tela. */
export async function revealGalleryPinAction(
  galleryUlid: string,
): Promise<ActionResult<{ pin: string | null }>> {
  try {
    const ctx = await getRequestContext();
    const result = await revealGalleryPin(ctx, { galleryUlid });
    return success(result.message, { pin: result.pin });
  } catch (error) {
    return actionFailure(error);
  }
}

// ---------------------------------------------------------------------------
// Publicar, encerrar, reativar, excluir

export async function publishGalleryAction(
  galleryUlid: string,
  notifyByEmail: boolean,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    return success((await publishGallery(ctx, { galleryUlid, notifyByEmail })).message);
  } catch (error) {
    return actionFailure(error);
  }
}

export async function closeGalleryAction(galleryUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    return success((await closeGallery(ctx, { galleryUlid })).message);
  } catch (error) {
    return actionFailure(error);
  }
}

export async function reactivateGalleryAction(
  galleryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, [A.expiresOn]);
  try {
    const ctx = await getRequestContext();
    return success((await reactivateGallery(ctx, { galleryUlid, ...fields })).message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/**
 * "Prorrogar prazo" (ESPEC-FASE-5, G5-D8): o novo prazo (`datetime-local`), "Avisar por e-mail"
 * e a versão lida pela tela (trava otimista).
 */
export async function extendSelectionDeadlineAction(
  galleryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, [A.newDueLocal, A.notifyByEmail, F.lockVersion]);
  try {
    const ctx = await getRequestContext();
    const { message } = await extendSelectionDeadline(ctx, {
      galleryUlid,
      newDueLocal: fields[A.newDueLocal],
      notify: fields[A.notifyByEmail],
      lockVersion: fields[F.lockVersion],
    });
    return success(message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/**
 * "Excluir galeria" (título digitado; com "Apagar também da biblioteca as fotos que não estão em
 * post", as fotos saem do servidor na mesma transação): no sucesso, a lista com o aviso.
 */
export async function deleteGalleryAction(
  galleryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, [A.confirmTitle, A.alsoPurgeMedia]);
  try {
    const ctx = await getRequestContext();
    const { purged } = await deleteGallery(ctx, { galleryUlid, ...fields });
    // O aviso vem pela lista (redirecionamento): com a caixa de apagar, não diz que as fotos ficaram.
    return {
      ok: true,
      redirectTo: withPanelNotice(
        GALLERY_ROUTES.list(),
        purged ? 'galeria-excluida-fotos-apagadas' : 'galeria-excluida',
      ),
    };
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

// ---------------------------------------------------------------------------
// Escolha recebida

/** "Reabrir seleção" (motivo que o cliente vê, novo prazo opcional). */
export async function reopenSelectionAction(
  galleryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, [A.reason, A.newDueLocal]);
  try {
    const ctx = await getRequestContext();
    return success((await reopenSelection(ctx, { galleryUlid, ...fields })).message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/**
 * "Registrar escolha pela agência": a lista colada ("12, 15 e 33", "IMG_1203 IMG_1207") vira as
 * fotos da galeria (`parsePastedSelection`); o que não casou volta no campo, para corrigir.
 */
export async function registerSelectionAction(
  galleryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, [A.pasted, A.reason, A.expectedSelectionVersion]);
  try {
    const ctx = await getRequestContext();
    const candidates = await galleryPasteCandidates(ctx, galleryUlid);
    const parsed = parsePastedSelection(
      fields.pasted ?? '',
      candidates.map((candidate) => ({
        ulid: candidate.ulid,
        number: candidate.number,
        stem: filenameStem(candidate.filename),
      })),
    );
    if (parsed.unmatched.length > 0) {
      throw ValidationError.field(A.pasted, GALLERY_MESSAGES.pasteUnmatched(parsed.unmatched));
    }
    if (parsed.ulids.length === 0) {
      throw ValidationError.field(A.pasted, GALLERY_MESSAGES.registerNeedsItems);
    }
    const result = await registerSelectionOnBehalf(ctx, {
      galleryUlid,
      itemUlids: parsed.ulids,
      reason: fields.reason,
      expectedSelectionVersion: fields.expectedSelectionVersion,
    });
    return success(result.message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Lançar cobrança no financeiro" (escolha antiga com extras e sem título, ESPEC-FASE-5 G.4). */
export async function billLegacyExtrasAction(submissionUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    return success((await billLegacyGalleryExtras(ctx, { submissionUlid })).message);
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Copiar nomes para o Lightroom": a lista (sem extensão, ", ") e o passo a passo. */
export async function lightroomNamesAction(
  galleryUlid: string,
): Promise<ActionResult<{ text: string }>> {
  try {
    const ctx = await getRequestContext();
    const result = await getLightroomNames(ctx, galleryUlid);
    if (result.count === 0) {
      return {
        ok: false,
        message: 'A escolha está vazia: não há nomes para copiar. Espere o cliente escolher.',
        errors: {},
        status: 409,
      };
    }
    return success(result.message, { text: result.text });
  } catch (error) {
    return actionFailure(error);
  }
}

/** Resposta da agência a um pedido de ajuste. */
export async function replyToCommentAction(
  itemUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, [A.body]);
  try {
    const ctx = await getRequestContext();
    return success((await replyToGalleryComment(ctx, { itemUlid, ...fields })).message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Ajuste feito" / "Marcar como pendente". */
export async function resolveCommentAction(
  commentUlid: string,
  resolved: boolean,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    return success((await resolveGalleryComment(ctx, { commentUlid, resolved })).message);
  } catch (error) {
    return actionFailure(error);
  }
}

// ---------------------------------------------------------------------------
// Entrega

/**
 * "Liberar download": escolhidas, todas ou as marcadas; o motivo de liberar sem esperar o pagamento
 * vai junto quando as extras não estão pagas no financeiro ("Marcar extras como pagas e liberar"
 * saiu: quem marca pago é o recebimento no financeiro, ESPEC-FASE-5 G5-D19).
 */
export async function releaseDownloadsAction(
  galleryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, [A.scope, A.unpaidReason, A.expectedReleaseVersion]);
  try {
    const ctx = await getRequestContext();
    const result = await releaseDownloads(ctx, {
      galleryUlid,
      scope: fields.scope,
      itemUlids: formData.getAll(A.itemUlids).filter((v) => typeof v === 'string'),
      unpaidReason: fields.unpaidReason,
      expectedReleaseVersion: fields.expectedReleaseVersion,
    });
    return success(result.message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Trocar arquivo" (a editada de uma foto) ou "Tirar editada" (`assetUlid` nulo). */
export async function setItemFinalAction(
  itemUlid: string,
  assetUlid: string | null,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    return success((await setItemFinal(ctx, { itemUlid, assetUlid })).message);
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Link do arquivo final" de um vídeo (só `https://`; vazio tira o link). */
export async function setExternalFinalUrlAction(
  itemUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, [A.url]);
  try {
    const ctx = await getRequestContext();
    return success((await setExternalFinalUrl(ctx, { itemUlid, ...fields })).message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Preparar .zip das liberadas" pela agência (sem e-mail: a tela mostra quando fica pronto). */
export async function requestGalleryZipAction(galleryUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    return success((await requestGalleryZip({ kind: 'session', ctx, galleryUlid })).message);
  } catch (error) {
    return actionFailure(error);
  }
}

// ---------------------------------------------------------------------------
// Tempo de guarda e extras pelo financeiro (ESPEC-FASE-5, G.4; trilha G2)

/** Prévia do tempo de guarda (sem gravar): quantas galerias apagam e quando. */
export async function previewGalleryRetentionAction(
  formData: FormData,
): Promise<ActionResult<{ count: number; firstLabel: string | null; confirmCount: number }>> {
  const fields = formFields(formData, [A.rawMonths, A.deliveredMonths]);
  try {
    const ctx = await getRequestContext();
    const preview = await previewGalleryRetention(ctx, fields);
    return success(preview.message, {
      count: preview.count,
      firstLabel: preview.firstLabel,
      confirmCount: preview.count,
    });
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Salvar tempo de guarda": a regra, a contagem conferida e "Entendi que as fotos apagadas não voltam." */
export async function saveGalleryRetentionAction(formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, [
    A.rawMonths,
    A.deliveredMonths,
    A.confirmCount,
    A.acknowledge,
  ]);
  try {
    const ctx = await getRequestContext();
    return success((await saveGalleryRetention(ctx, fields)).message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Fotos extras": vencimento da cobrança em dias depois da escolha. */
export async function saveExtrasBillingAction(formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, [A.dueDays]);
  try {
    const ctx = await getRequestContext();
    return success((await saveExtrasBilling(ctx, fields)).message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Guardar até eu excluir" ligado (`hold = true`) ou desligado. */
export async function setRetentionHoldAction(
  galleryUlid: string,
  hold: boolean,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    return success((await setGalleryRetentionHold(ctx, { galleryUlid, hold })).message);
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Apagar fotos agora" (galeria encerrada, título digitado, o que apagar). */
export async function purgeGalleryMediaAction(
  galleryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, [A.purgeScope, A.confirmTitle]);
  try {
    const ctx = await getRequestContext();
    const result = await purgeGalleryMedia(ctx, {
      galleryUlid,
      scope: fields.purgeScope,
      confirmTitle: fields.confirmTitle,
    });
    return success(result.message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}
