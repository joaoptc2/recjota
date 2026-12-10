import { z } from 'zod';
import { PostType } from '../enums/post-type';
import { captionLength, POST_FIELD_LIMITS } from '../rules/posts';
import { cleanMultilineText } from '../rules/text';

/**
 * Formulário do composer (`PostComposer::persist`, POSTS-071): o mesmo
 * schema valida o "Salvar rascunho" e o salvamento automático. Os ULIDs
 * (conta, campanha, mídias, contas extras) são conferidos no caso de uso:
 * existem, são do cliente do post e quem age os alcança (POSTS-247). A data
 * chega como o campo `datetime-local` a manda e é convertida no fuso do
 * cliente pelo caso de uso. Mensagens em pt-BR dizem o que fazer (no Laravel
 * eram as do framework, em inglês, e nem apareciam na tela, POSTS-134,
 * POSTS-220).
 */

export const POST_CAPTION_MAX = POST_FIELD_LIMITS.captionMax;
export const POST_FIRST_COMMENT_MAX = POST_FIELD_LIMITS.firstCommentMax;
/** Teto de itens de lista num pedido montado à mão (o tipo limita a 10 mídias). */
const LIST_MAX = 50;

const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;

export const POST_FORM_MESSAGES = Object.freeze({
  type: 'Escolha um tipo de post da lista.',
  captionTooLong: `A legenda pode ter no máximo ${POST_CAPTION_MAX.toLocaleString('pt-BR')} caracteres. Resuma o texto e tente de novo.`,
  firstCommentTooLong: `O primeiro comentário pode ter no máximo ${POST_FIRST_COMMENT_MAX.toLocaleString('pt-BR')} caracteres. Resuma o texto e tente de novo.`,
  scheduledAt: 'A data de agendamento não é válida. Escolha a data e a hora de novo no calendário.',
  tooManyItems: 'A lista enviada tem itens demais. Recarregue a página e tente de novo.',
  version: 'Versão do post inválida. Recarregue a página e tente de novo.',
});

/** Texto livre de várias linhas: sem controles (o NUL dava erro 500) nem marcas de direção. Só espaços = vazio. */
function longText(max: number, message: string) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanMultilineText(value ?? ''))
    .refine((value) => captionLength(value) <= max, message)
    .transform((value) => (value.trim() === '' ? null : value));
}

/** ULID opcional ('' = nenhum). O formato é conferido no caso de uso, com a mensagem do campo. */
const optionalRef = z
  .string()
  .optional()
  .nullable()
  .transform((value) => {
    const trimmed = (value ?? '').trim();
    return trimmed === '' ? null : trimmed;
  });

const refList = z
  .array(z.string())
  .max(LIST_MAX, POST_FORM_MESSAGES.tooManyItems)
  .optional()
  .transform((list) => (list ?? []).map((item) => item.trim()).filter((item) => item !== ''));

/** Número que a tela recebeu ('' = nenhum): inteiro a partir de `min`, senão erro geral de versão. */
function screenNumber(min: number) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value, context) => {
      const trimmed = (value ?? '').trim();
      if (trimmed === '') {
        return null;
      }
      const number = Number(trimmed);
      if (!Number.isSafeInteger(number) || number < min) {
        context.addIssue({ code: 'custom', message: POST_FORM_MESSAGES.version });
        return z.NEVER;
      }
      return number;
    });
}

export const postComposerSchema = z.object({
  /** Cliente do post novo (no post existente vale o do post). */
  clientUlid: optionalRef,
  /** Post em edição ('' = post novo). */
  postUlid: optionalRef,
  /** `current_version` que estava na tela (mostrada no composer e na mensagem do conflito). */
  expectedVersion: screenNumber(1),
  /**
   * `lock_version` que a tela recebeu: o token de concorrência do post (POSTS-331, B-06 a
   * B-08). Qualquer UPDATE no post depois que a tela abriu (outra aba, o envio, a decisão,
   * o reagendamento) muda o valor gravado, e o salvamento é recusado com 409. Só
   * expectativa: o valor nunca é gravado.
   */
  expectedLockVersion: screenNumber(0),
  type: z.enum(PostType.values, { error: POST_FORM_MESSAGES.type }),
  caption: longText(POST_CAPTION_MAX, POST_FORM_MESSAGES.captionTooLong),
  firstComment: longText(POST_FIRST_COMMENT_MAX, POST_FORM_MESSAGES.firstCommentTooLong),
  socialAccount: optionalRef,
  campaign: optionalRef,
  scheduledAt: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').trim())
    .refine((value) => value === '' || LOCAL_DATETIME.test(value), POST_FORM_MESSAGES.scheduledAt)
    .transform((value) => (value === '' ? null : value)),
  /** ULIDs das mídias, na ordem do carrossel. */
  media: refList,
  /** "Publicar também em": contas que ganham um post irmão (só no "Salvar rascunho"). */
  extraAccounts: refList,
});

export type PostComposerInput = z.input<typeof postComposerSchema>;
export type PostComposerData = z.output<typeof postComposerSchema>;

/** Nomes dos campos do formulário (FormData) do composer. */
export const POST_FORM_FIELDS = Object.freeze({
  clientUlid: 'clientUlid',
  postUlid: 'postUlid',
  expectedVersion: 'expectedVersion',
  expectedLockVersion: 'expectedLockVersion',
  type: 'type',
  caption: 'caption',
  firstComment: 'firstComment',
  socialAccount: 'socialAccount',
  campaign: 'campaign',
  scheduledAt: 'scheduledAt',
  media: 'media',
  extraAccounts: 'extraAccounts',
});
