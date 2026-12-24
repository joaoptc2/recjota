import 'server-only';
import { getEnv } from '@/server/lib/env';
import { createLogger, type Logger } from '@/server/lib/logger';
import { apiOrigin, INTEGRATION_ORIGINS } from '../endpoints';
import { InstagramClient, type InstagramClientConfig } from './client';
import { InstagramInsights, type SocialInsights } from './insights';
import { InstagramPublisher, type SocialPublisher } from './publisher';
import type { InstagramApi } from './types';

export { InstagramClient } from './client';
export * from './errors';
export type * from './insights';
export { InstagramInsights } from './insights';
export type * from './publisher';
export { InstagramPublisher } from './publisher';
export type * from './types';

/**
 * Escopos pedidos na autorização (`config/services.php`, INSTAGRAM-022), nesta ordem. O quarto,
 * `instagram_business_manage_insights`, é divergência do Laravel (que pedia só os três primeiros
 * e por isso recebia o código 10 em todo insight): sem ele não há métricas. Não é obrigatório —
 * a conexão segue sem ele, com o aviso (ARQUITETURA §24 e §27). Para contas de clientes, a Meta
 * só o concede com Advanced Access (App Review e Business Verification, DEPLOY §11.1).
 */
export const INSTAGRAM_SCOPES = Object.freeze([
  'instagram_business_basic',
  'instagram_business_content_publish',
  'instagram_business_manage_comments',
  'instagram_business_manage_insights',
] as const);

/** Prazo de cada chamada (`services.instagram.timeout`, 8 s). */
export const INSTAGRAM_TIMEOUT_MS = 8_000;
/** Validade de um token longo sem `expires_in` (`token_ttl_days`). */
export const INSTAGRAM_TOKEN_TTL_DAYS = 60;

/** Configuração lida do `.env` (os testes sobrescrevem campos). */
export function instagramConfigFromEnv(
  overrides: Partial<InstagramClientConfig> = {},
): InstagramClientConfig {
  const env = getEnv();
  return {
    appId: env.IG_APP_ID,
    appSecret: env.IG_APP_SECRET,
    redirectUri: env.IG_REDIRECT_URI,
    apiVersion: env.IG_API_VERSION,
    webhookVerifyToken: env.IG_WEBHOOK_VERIFY_TOKEN,
    scopes: INSTAGRAM_SCOPES,
    timeoutMs: INSTAGRAM_TIMEOUT_MS,
    tokenTtlDays: INSTAGRAM_TOKEN_TTL_DAYS,
    graphOrigin: apiOrigin(INTEGRATION_ORIGINS.instagramGraph),
    oauthOrigin: apiOrigin(INTEGRATION_ORIGINS.instagramOauth),
    authorizeUrl: `${INTEGRATION_ORIGINS.instagramAuthorize}/oauth/authorize`,
    appUrl: env.APP_URL,
    logger: createLogger({ integration: 'instagram' }),
    now: () => new Date(),
    ...overrides,
  };
}

/** O cliente da integração, com a configuração do `.env`. */
export function getInstagramClient(
  overrides: { logger?: Logger; now?: () => Date } = {},
): InstagramApi {
  return new InstagramClient(instagramConfigFromEnv(overrides));
}

/**
 * O publisher do motor de publicação (passo C2): `SocialPublisher` por cima do cliente HTTP,
 * com o prazo de 8 s por chamada e sem orçamento total (os jobs não estão numa requisição do
 * usuário).
 */
export function getSocialPublisher(
  overrides: { logger?: Logger; now?: () => Date } = {},
): SocialPublisher {
  return new InstagramPublisher(getInstagramClient(overrides));
}

/**
 * A leitura de métricas da coleta diária (Fase D, passo D1): `SocialInsights` por cima do
 * cliente HTTP, com o prazo de 8 s por chamada e sem orçamento total (roda nos jobs).
 */
export function getSocialInsights(
  overrides: { logger?: Logger; now?: () => Date } = {},
): SocialInsights {
  const logger = overrides.logger ?? createLogger({ integration: 'instagram' });
  return new InstagramInsights(getInstagramClient({ ...overrides, logger }), logger);
}
