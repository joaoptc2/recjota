import { z } from 'zod';
import { MANUAL_PUBLISH_MESSAGES, parseInstagramPermalink } from '../rules/manual-publish';

/**
 * "Publicar de novo" da página do post (`retryFailedPost`): o único campo é o ULID do post. O
 * caso de uso responde 404 a qualquer outra coisa, como `findPostByUlid`.
 */
export const retryPostSchema = z.object({
  postUlid: z
    .string()
    .length(26)
    .regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
});

/**
 * `cli posts:cancel` (`cancelDuePost`): o ULID do post, como no "Publicar de novo". O caso de uso
 * responde 404 a qualquer outra coisa.
 */
export const cancelDuePostSchema = retryPostSchema;

const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;

/** Campos do formulário "Marcar como publicado" (FormData). */
export const MARK_PUBLISHED_FIELDS = Object.freeze({
  postUlid: 'postUlid',
  expectedLockVersion: 'expectedLockVersion',
  publishedAt: 'publishedAt',
  /** O "agora" com que a tela preencheu "Publicado em" (oculto): sem mexer, vale o agora do envio. */
  publishedAtShown: 'publishedAtShown',
  permalink: 'permalink',
});

/**
 * "Marcar como publicado" (`markPostPublished`, Fase 1; ARQUITETURA §34). O ULID passa pelo
 * mesmo formato do "Publicar de novo" (outro valor → 404 no caso de uso). O `lock_version` que a
 * tela recebeu é obrigatório (o token de concorrência do post: mudou → 409). A data chega como o
 * campo `datetime-local` a manda (vazio = agora) e é convertida no fuso do cliente pelo caso de
 * uso; o link é opcional e precisa ser do Instagram (`parseInstagramPermalink`).
 */
export const markPublishedSchema = z.object({
  postUlid: z.string().trim(),
  expectedLockVersion: z
    .string()
    .optional()
    .nullable()
    .transform((value, context) => {
      const number = Number((value ?? '').trim());
      if ((value ?? '').trim() === '' || !Number.isSafeInteger(number) || number < 0) {
        context.addIssue({ code: 'custom', message: MANUAL_PUBLISH_MESSAGES.version });
        return z.NEVER;
      }
      return number;
    }),
  publishedAt: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').trim())
    .refine(
      (value) => value === '' || LOCAL_DATETIME.test(value),
      MANUAL_PUBLISH_MESSAGES.publishedAt,
    )
    .transform((value) => (value === '' ? null : value)),
  publishedAtShown: z
    .string()
    .optional()
    .nullable()
    .transform((value) => {
      const text = (value ?? '').trim();
      return LOCAL_DATETIME.test(text) ? text : null;
    }),
  permalink: z
    .string()
    .optional()
    .nullable()
    .transform((value, context) => {
      const text = (value ?? '').trim();
      if (text === '') {
        return null;
      }
      const parsed = parseInstagramPermalink(text);
      if (parsed === null) {
        context.addIssue({ code: 'custom', message: MANUAL_PUBLISH_MESSAGES.permalink });
        return z.NEVER;
      }
      return parsed;
    }),
});

export type MarkPublishedInput = z.input<typeof markPublishedSchema>;
export type MarkPublishedData = z.output<typeof markPublishedSchema>;
