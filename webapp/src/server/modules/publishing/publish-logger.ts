import 'server-only';
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { publishLogs, socialAccounts } from '@/server/db/schema';
import { InstagramApiError } from '@/server/integrations/instagram/errors';
import { getEnv } from '@/server/lib/env';
import { maskSecret, scrubSecrets } from '@/server/lib/secret-mask';
import { readSecretColumn } from '@/server/modules/instagram/tokens';
import type { PublishStage } from '@/shared/enums/publish-stage';
import { cleanMultilineText } from '@/shared/rules/text';

/**
 * Registro de cada chamada do motor de publicação em `publish_logs` (`PublishLogger.php`,
 * INSTAGRAM-120 a INSTAGRAM-122). Pronto para o motor do passo C2 (ARQUITETURA, seção 24,
 * "Contratos para o C2").
 *
 * Tokens e segredos passam pela máscara **antes** de gravar: por chave (`access_token`,
 * `client_secret`, `refresh_token`, `token`, `app_secret`, sem diferenciar maiúsculas, em
 * qualquer profundidade) e por valor (qualquer texto que contenha o `access_token` ou o
 * `refresh_token` da conta do post, ou o segredo do app, inteiro ou codificado para URL). O
 * log é lido por gestores na tela de saúde, não por operadores.
 */

/** Chaves cujo valor texto é sempre mascarado, esteja onde estiver no payload. */
export const PUBLISH_LOG_SECRET_KEYS: readonly string[] = Object.freeze([
  'access_token',
  'client_secret',
  'refresh_token',
  'token',
  'app_secret',
]);

/** O post como o motor o tem em mãos: id, contador de tentativas e a conta. */
export interface PublishLogPost {
  id: number;
  publishAttempts: number;
  socialAccountId: number | null;
}

export type PublishPayload = Record<string, unknown>;

type Secrets = ReadonlyArray<string | null | undefined>;

/**
 * Máscara por chave e por valor, em qualquer profundidade (INSTAGRAM-121). Todo texto (valor
 * e chave) sai também sem NUL, sem os demais controles e sem os de direção (`cleanMultilineText`): a
 * resposta e a mensagem de erro trazem texto da Meta (o `status` do container, o
 * `error_user_msg`), e o Postgres recusa o `\u0000` em `jsonb` e o NUL em `text` — o job
 * cairia ao gravar o log (passo C2).
 */
export function maskPublishPayload(data: unknown, secrets: Secrets): unknown {
  if (Array.isArray(data)) {
    return data.map((item) => maskPublishPayload(item, secrets));
  }
  if (data !== null && typeof data === 'object') {
    const out: Record<string, unknown> = {};
    for (const [rawKey, value] of Object.entries(data as Record<string, unknown>)) {
      // A chave também vem da Meta (a resposta crua): sem NUL nem controles, como os valores.
      const key = cleanMultilineText(rawKey);
      if (typeof value === 'string' && PUBLISH_LOG_SECRET_KEYS.includes(key.toLowerCase())) {
        out[key] = maskSecret(value);
      } else {
        out[key] = maskPublishPayload(value, secrets);
      }
    }
    return out;
  }
  return typeof data === 'string' ? cleanMultilineText(scrubSecrets(data, secrets)) : data;
}

/** Os segredos que não podem aparecer no log deste post. */
async function secretsOf(db: DbOrTx, post: PublishLogPost): Promise<Secrets> {
  const appSecret = getEnv().IG_APP_SECRET;
  if (post.socialAccountId === null) {
    return [appSecret];
  }
  const [account] = await db
    .select({ accessToken: socialAccounts.accessToken, refreshToken: socialAccounts.refreshToken })
    .from(socialAccounts)
    .where(eq(socialAccounts.id, post.socialAccountId))
    .limit(1);
  return [
    readSecretColumn(account?.accessToken),
    readSecretColumn(account?.refreshToken),
    appSecret,
  ];
}

/**
 * Resposta gravada para uma falha da API sem corpo informado: o que a Graph API devolveu
 * (código, subcódigo, tipo, status, trace, mensagem ao usuário e `network` só quando
 * verdadeiro) — é o que o suporte da Meta pede (INSTAGRAM-122).
 */
export function failureResponseOf(error: unknown): PublishPayload | null {
  if (!(error instanceof InstagramApiError)) {
    return null;
  }
  const fields: Record<string, unknown> = {
    code: error.apiCode,
    error_subcode: error.apiSubcode,
    type: error.apiType,
    http_status: error.httpStatus,
    fbtrace_id: error.traceId,
    error_user_msg: error.userMessage,
    network: error.network ? true : null,
  };
  return {
    error: Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)),
  };
}

async function write(
  db: DbOrTx,
  post: PublishLogPost,
  stage: PublishStage,
  request: PublishPayload,
  response: PublishPayload | null,
  succeeded: boolean,
  error: string | null,
): Promise<number> {
  const secrets = await secretsOf(db, post);
  const [row] = await db
    .insert(publishLogs)
    .values({
      postId: post.id,
      // publish_attempts só sobe quando a tentativa falha: a corrente é a seguinte.
      attempt: Math.min(post.publishAttempts + 1, 32_767),
      stage,
      request: maskPublishPayload(request, secrets) as PublishPayload,
      response:
        response === null ? null : (maskPublishPayload(response, secrets) as PublishPayload),
      succeeded,
      error: error === null ? null : cleanMultilineText(scrubSecrets(error, secrets)),
    })
    .returning({ id: publishLogs.id });
  return row?.id ?? 0;
}

/** Chamada que deu certo. Devolve o id da linha. */
export function recordPublishSuccess(
  db: DbOrTx,
  post: PublishLogPost,
  stage: PublishStage,
  request: PublishPayload,
  response: PublishPayload | null = null,
): Promise<number> {
  return write(db, post, stage, request, response, true, null);
}

/** Chamada que falhou (`error` = a exceção ou o texto). Devolve o id da linha. */
export function recordPublishFailure(
  db: DbOrTx,
  post: PublishLogPost,
  stage: PublishStage,
  request: PublishPayload,
  error: unknown,
  response: PublishPayload | null = null,
): Promise<number> {
  const message = error instanceof Error ? error.message : String(error);
  return write(db, post, stage, request, response ?? failureResponseOf(error), false, message);
}
