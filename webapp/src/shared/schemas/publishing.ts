import { z } from 'zod';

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
