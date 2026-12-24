import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import { withPanelNotice } from '@/shared/panel-notices';
import { type ComposerSaveData, POST_ROUTES } from '@/shared/posts-view';
import { POST_FORM_FIELDS } from '@/shared/schemas/posts';
import { MARK_PUBLISHED_FIELDS } from '@/shared/schemas/publishing';
import { markPostPublished } from './actions/mark-published';
import { type SaveMode, savePostDraft } from './actions/save-post';
import { savedAtLabel, toPostState } from './queries';
import { POST_MESSAGES } from './rules';

/**
 * Funções prontas para as Server Actions do composer: recebem o FormData do
 * formulário (os mesmos campos no "Salvar rascunho" e no salvamento
 * automático), chamam o caso de uso e devolvem `ActionResult` em pt-BR. Erro
 * de domínio (transição ilegal, mídia de outro cliente, versão desatualizada)
 * vira mensagem na tela, nunca erro 500 (Adaptações para a VPS, item 10).
 */

function composerInput(formData: FormData) {
  const F = POST_FORM_FIELDS;
  const list = (name: string) =>
    formData.getAll(name).filter((value): value is string => typeof value === 'string');
  return {
    clientUlid: formText(formData, F.clientUlid),
    postUlid: formText(formData, F.postUlid),
    expectedVersion: formText(formData, F.expectedVersion),
    expectedLockVersion: formText(formData, F.expectedLockVersion),
    type: formText(formData, F.type),
    caption: formText(formData, F.caption),
    firstComment: formText(formData, F.firstComment),
    socialAccount: formText(formData, F.socialAccount),
    campaign: formText(formData, F.campaign),
    scheduledAt: formText(formData, F.scheduledAt),
    media: list(F.media),
    extraAccounts: list(F.extraAccounts),
  };
}

async function save(formData: FormData, mode: SaveMode, now: Date) {
  const ctx = await getRequestContext();
  const result = await savePostDraft(ctx, composerInput(formData), { mode });
  const data: ComposerSaveData = {
    post: toPostState(result.post),
    savedAtLabel: savedAtLabel(result.client.timezone, now),
    editUrl: POST_ROUTES.edit(result.post.ulid),
    siblingsCreated: result.siblings.length,
  };
  return { data, created: result.created };
}

/**
 * "Salvar rascunho" (POSTS-073): post novo (ou que acabou de ganhar os
 * irmãos) vai para a edição com o aviso "Rascunho salvo." pela URL; post
 * que já estava em edição fica na tela, com "Rascunho salvo." e a situação
 * nova (sem recarregar o composer e perder o foco de quem escreve).
 */
export async function saveDraftAction(formData: FormData): Promise<ActionResult<ComposerSaveData>> {
  try {
    const { data, created } = await save(formData, 'save', new Date());
    if (created || data.siblingsCreated > 0) {
      return {
        ok: true,
        redirectTo: withPanelNotice(
          data.editUrl,
          data.siblingsCreated > 0 ? 'rascunho-salvo-irmaos' : 'rascunho-salvo',
        ),
      };
    }
    return { ok: true, message: POST_MESSAGES.draftSaved, data };
  } catch (error) {
    return actionFailure(error);
  }
}

/**
 * Salvamento automático (POSTS-074): a tela chama a cada 20 s quando algo
 * mudou; devolve a situação do post e a hora ("salvo automaticamente às
 * HH:MM:SS", no fuso do cliente). Erro volta como mensagem: a tela mostra e
 * continua deixando a pessoa escrever.
 */
export async function autosaveAction(
  formData: FormData,
  now: Date = new Date(),
): Promise<ActionResult<ComposerSaveData>> {
  try {
    return { ok: true, data: (await save(formData, 'autosave', now)).data };
  } catch (error) {
    return actionFailure(error);
  }
}

/**
 * "Marcar como publicado" (Fase 1; ARQUITETURA §34): o formulário da seção de publicação da
 * página do post (ULID, `lock_version` da tela, data e hora local opcional e o link opcional).
 * Erro de domínio (situação que não deixa, post que mudou, data no futuro, link que não é do
 * Instagram) vira mensagem na tela; o que foi digitado volta em `values` para o formulário.
 */
export async function markPublishedAction(formData: FormData): Promise<ActionResult> {
  const F = MARK_PUBLISHED_FIELDS;
  const input = {
    postUlid: formText(formData, F.postUlid) ?? '',
    expectedLockVersion: formText(formData, F.expectedLockVersion),
    publishedAt: formText(formData, F.publishedAt),
    publishedAtShown: formText(formData, F.publishedAtShown),
    permalink: formText(formData, F.permalink),
  };
  try {
    const ctx = await getRequestContext();
    const result = await markPostPublished(ctx, input);
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, {
      values: { publishedAt: input.publishedAt ?? '', permalink: input.permalink ?? '' },
    });
  }
}
