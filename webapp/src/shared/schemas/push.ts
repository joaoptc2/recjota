import { z } from 'zod';
import { isAllowedPushEndpoint, isP256PublicKey, PUSH_ENDPOINT_MAX } from '../rules/push';

/**
 * Inscrição de Web Push vinda do navegador (`PushSubscription.toJSON()`):
 * endereço de um serviço de push conhecido (`isAllowedPushEndpoint`) e as
 * chaves em base64url — `p256dh` de 65 bytes (ponto não comprimido da curva
 * P-256: começa com 0x04, "B" em base64url, e está na curva) e `auth` de 16
 * bytes. O endereço é ASCII imprimível de até 2.048 caracteres (= bytes). Qualquer outra coisa é
 * recusada com mensagem, nunca erro 500.
 */

export const PUSH_SCHEMA_MESSAGES = Object.freeze({
  endpoint:
    'O navegador entregou um endereço de avisos que o sistema não reconhece. Atualize o navegador e tente de novo.',
  keys: 'O navegador entregou chaves de aviso inválidas. Desative e ative os avisos de novo.',
});

const stripPadding = (value: unknown) =>
  typeof value === 'string' ? value.trim().replace(/=+$/, '') : value;

const endpoint = z
  .string(PUSH_SCHEMA_MESSAGES.endpoint)
  .trim()
  .max(PUSH_ENDPOINT_MAX, PUSH_SCHEMA_MESSAGES.endpoint)
  .refine(isAllowedPushEndpoint, PUSH_SCHEMA_MESSAGES.endpoint);

export const pushEndpointSchema = z.object({ endpoint });

export const pushSubscriptionSchema = z.object({
  endpoint,
  p256dh: z.preprocess(
    stripPadding,
    z
      .string(PUSH_SCHEMA_MESSAGES.keys)
      .regex(/^B[A-Za-z0-9_-]{86}$/, PUSH_SCHEMA_MESSAGES.keys)
      // Um ponto da curva P-256, não só o formato (o worker não consegue cifrar para outra coisa).
      .refine(isP256PublicKey, PUSH_SCHEMA_MESSAGES.keys),
  ),
  auth: z.preprocess(
    stripPadding,
    z.string(PUSH_SCHEMA_MESSAGES.keys).regex(/^[A-Za-z0-9_-]{22}$/, PUSH_SCHEMA_MESSAGES.keys),
  ),
  /** `expirationTime` do navegador (ms desde 1970), quando ele informa. */
  expirationTime: z.number().int().positive().max(8_640_000_000_000_000).nullish().catch(null),
});

export type PushSubscriptionInput = z.input<typeof pushSubscriptionSchema>;
