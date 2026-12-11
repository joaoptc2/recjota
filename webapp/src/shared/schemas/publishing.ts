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
