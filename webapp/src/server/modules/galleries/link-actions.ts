import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import type { GallerySelectionSummary } from '@/shared/galleries-view';
import { GALLERY_VIEWER_FIELDS } from '@/shared/schemas/galleries';
import {
  enterGallery,
  type GalleryAccess,
  registerGalleryOpen,
  writeGallerySessionCookie,
} from './access';
import {
  commentOnItem,
  type SubmissionResult,
  setSelected,
  setSuggested,
  submitSelection,
} from './actions/selection';
import { requestGalleryZip, type ZipRequestResult } from './downloads';

/**
 * Ponte das Server Actions de quem escolhe: o link público (`src/app/_actions/gallery-link.ts`,
 * com `{ kind: 'link', token }`) e o portal (`src/app/_actions/galleries.ts`, com
 * `{ kind: 'portal', ctx, galleryUlid }` e o contexto da sessão). Lê o `FormData`, chama o caso de
 * uso e devolve `ActionResult` com a mensagem da tela (o erro de domínio vira a mensagem; nada de
 * token, PIN ou cookie no retorno). Só `entrarNaGaleria` grava o cookie da sessão (F.8.3).
 */

const F = GALLERY_VIEWER_FIELDS;
export const GALLERY_LINK_FIELDS = F;

/** Quem age: o visitante do link (o token) ou o usuário do portal (a galeria por ULID). */
export type ViewerTarget =
  | { kind: 'link'; token: string }
  | { kind: 'portal'; galleryUlid: string };

async function accessOf(target: ViewerTarget): Promise<GalleryAccess> {
  if (target.kind === 'link') {
    return { kind: 'link', token: target.token };
  }
  return { kind: 'portal', ctx: await getRequestContext(), galleryUlid: target.galleryUlid };
}

/** "Ver as fotos" / "Entrar" (com o PIN quando a galeria pede). */
export async function enterGalleryAction(
  token: string,
  formData: FormData,
): Promise<ActionResult<{ entered: boolean }>> {
  try {
    const result = await enterGallery(token, { pin: formText(formData, F.pin) ?? null });
    if (result.kind === 'unavailable') {
      return {
        ok: false,
        message: result.message,
        errors: {},
        status: result.state === 'not_found' ? 404 : result.state === 'locked' ? 403 : 410,
      };
    }
    await writeGallerySessionCookie(result.cookie);
    return { ok: true, message: '', data: { entered: true } };
  } catch (error) {
    return actionFailure(error);
  }
}

/** ♥ numa foto (quem decide). */
export async function setSelectedAction(
  target: ViewerTarget,
  formData: FormData,
): Promise<ActionResult<{ summary: GallerySelectionSummary }>> {
  try {
    const result = await setSelected(await accessOf(target), {
      itemUlid: formText(formData, F.itemUlid),
      selected: formText(formData, F.selected),
    });
    return { ok: true, message: result.message, data: { summary: result.summary } };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Sugerir" numa foto (quem sugere). */
export async function setSuggestedAction(
  target: ViewerTarget,
  formData: FormData,
): Promise<ActionResult> {
  try {
    const result = await setSuggested(await accessOf(target), {
      itemUlid: formText(formData, F.itemUlid),
      suggested: formText(formData, F.suggested),
    });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

/** Pedido de ajuste numa foto (atalho ou texto). */
export async function commentOnItemAction(
  target: ViewerTarget,
  formData: FormData,
): Promise<ActionResult> {
  const values = { body: formText(formData, F.body) ?? '' };
  try {
    const result = await commentOnItem(await accessOf(target), {
      itemUlid: formText(formData, F.itemUlid),
      shortcut: formText(formData, F.shortcut),
      body: formText(formData, F.body),
    });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values });
  }
}

/** "Enviar minha escolha". */
export async function submitSelectionAction(
  target: ViewerTarget,
  formData: FormData,
): Promise<ActionResult<Pick<SubmissionResult, 'submissionUlid' | 'round' | 'repeated'>>> {
  try {
    const result = await submitSelection(await accessOf(target), {
      expectedSelectionVersion: formText(formData, F.expectedSelectionVersion),
      acknowledgeExtras: formText(formData, F.acknowledgeExtras),
      expectedIncludedCount: formText(formData, F.expectedIncludedCount),
      expectedExtraPriceCents: formText(formData, F.expectedExtraPriceCents),
    });
    return {
      ok: true,
      message: result.message,
      data: {
        submissionUlid: result.submissionUlid,
        round: result.round,
        repeated: result.repeated,
      },
    };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Baixar todas": pede o .zip das liberadas. */
export async function requestZipAction(
  target: ViewerTarget,
): Promise<ActionResult<Pick<ZipRequestResult, 'downloadUlid' | 'status'>>> {
  try {
    const result = await requestGalleryZip(await accessOf(target));
    return {
      ok: true,
      message: result.message,
      data: { downloadUlid: result.downloadUlid, status: result.status },
    };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Abriu" nas visitas com cookie (chamado pela tela depois da hidratação). */
export async function registerOpenAction(
  token: string,
): Promise<ActionResult<{ counted: boolean }>> {
  try {
    const result = await registerGalleryOpen(token);
    return { ok: true, message: '', data: result };
  } catch (error) {
    return actionFailure(error);
  }
}
