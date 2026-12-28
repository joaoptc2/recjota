import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { hitRateLimit, RATE_LIMITS, rateLimitIp } from '@/server/auth/rate-limit';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { MorphType, socialAccounts } from '@/server/db/schema';
import { removeQueuedJobs } from '@/server/jobs/purge';
import { enqueue, JobName, QueueName } from '@/server/jobs/queues';
import { hmacSign, safeEqual } from '@/server/lib/crypto';
import { getEnv } from '@/server/lib/env';
import { ServiceUnavailableError } from '@/server/lib/errors';
import { createLogger, type Logger } from '@/server/lib/logger';
import { cleanMultilineText } from '@/shared/rules/text';

/**
 * Webhook do Instagram (`InstagramWebhookController` + `ProcessInstagramWebhookJob`,
 * INSTAGRAM-126 a INSTAGRAM-130, INSTAGRAM-156, INSTAGRAM-236, INSTAGRAM-357, INSTAGRAM-370,
 * INSTAGRAM-394; adaptação 12 da paridade).
 *
 * - GET (verificação): 403 "Token de verificação inválido." sem `IG_WEBHOOK_VERIFY_TOKEN`,
 *   com `hub.mode` ≠ `subscribe` ou com `hub.verify_token` diferente (tempo constante); 200
 *   `text/plain` com exatamente o `hub.challenge` (vazio sem ele). No Next os parâmetros
 *   chegam **com ponto** (o PHP os trocava por `_`).
 * - POST: HMAC-SHA256 do **corpo bruto** com o segredo do app, comparado em tempo constante com
 *   o `X-Hub-Signature-256: sha256=<hex>`; ausente, inválida ou corpo alterado → 403
 *   "Assinatura inválida." sem enfileirar; corpo assinado que não é objeto JSON → 400 "Corpo
 *   inválido."; válido → enfileira `process-instagram-webhook` e responde na hora 200
 *   "EVENT_RECEIVED". Com o Redis fora, 503 (a Meta tenta de novo).
 * - Recusas contam por IP (`RATE_LIMITS.webhookRejected`): acima do teto, 429 e sem log.
 *
 * O processamento (worker) só registra: log "Webhook do Instagram recebido" e uma linha de
 * auditoria `webhook`/`instagram.{campo}` ligada à conta quando ela existe.
 */

export const WEBHOOK_RESPONSES = Object.freeze({
  invalidVerifyToken: 'Token de verificação inválido.',
  invalidSignature: 'Assinatura inválida.',
  invalidBody: 'Corpo inválido.',
  received: 'EVENT_RECEIVED',
  tooMany: 'Muitas tentativas recusadas. Tente de novo em instantes.',
  unavailable: 'Serviço indisponível. Tente de novo em instantes.',
});

/** Teto do corpo do POST (os eventos da Meta têm poucos KB). */
export const WEBHOOK_MAX_BYTES = 256 * 1024;

export interface WebhookResponse {
  status: number;
  body: string;
}

const log = createLogger({ module: 'instagram', route: 'webhook' });

/** `X-Hub-Signature-256` confere com o HMAC do corpo bruto (INSTAGRAM-128). */
export function isValidHubSignature(
  rawBody: Uint8Array | string,
  header: string | null,
  appSecret: string,
): boolean {
  if (appSecret === '' || header === null || !header.startsWith('sha256=')) {
    return false;
  }
  const expected = hmacSign(Buffer.from(rawBody), appSecret, 'hex');
  return safeEqual(expected, header.slice('sha256='.length));
}

/** Conta a recusa do IP; `true` quando passou do teto (responde 429, sem log). */
async function rejectedTooOften(ip: string): Promise<boolean> {
  try {
    const count = await hitRateLimit(RATE_LIMITS.webhookRejected, rateLimitIp(ip));
    return count > RATE_LIMITS.webhookRejected.max;
  } catch {
    // Sem Redis o limite não vale; a recusa continua sendo 403.
    return false;
  }
}

/** GET de verificação da assinatura do webhook (INSTAGRAM-127). */
export async function verifyInstagramWebhook(
  params: URLSearchParams,
  ip: string,
): Promise<WebhookResponse> {
  const expected = getEnv().IG_WEBHOOK_VERIFY_TOKEN;
  const received = params.get('hub.verify_token') ?? '';
  if (expected === '' || params.get('hub.mode') !== 'subscribe' || !safeEqual(expected, received)) {
    if (await rejectedTooOften(ip)) {
      return { status: 429, body: WEBHOOK_RESPONSES.tooMany };
    }
    log.warn({ ip }, 'Webhook do Instagram: verificação recusada');
    return { status: 403, body: WEBHOOK_RESPONSES.invalidVerifyToken };
  }
  return { status: 200, body: params.get('hub.challenge') ?? '' };
}

/** POST de um evento (INSTAGRAM-128, INSTAGRAM-129). */
export async function receiveInstagramWebhook(
  rawBody: Uint8Array,
  signature: string | null,
  ip: string,
): Promise<WebhookResponse> {
  if (!isValidHubSignature(rawBody, signature, getEnv().IG_APP_SECRET)) {
    if (await rejectedTooOften(ip)) {
      return { status: 429, body: WEBHOOK_RESPONSES.tooMany };
    }
    log.warn({ ip }, 'Webhook do Instagram: assinatura ausente ou inválida');
    return { status: 403, body: WEBHOOK_RESPONSES.invalidSignature };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(rawBody).toString('utf8'), ((_key, value, context) =>
      typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)
        ? (context?.source ?? String(value))
        : value) as (key: string, value: unknown, context?: { source?: string }) => unknown);
  } catch {
    payload = null;
  }
  // Só objeto: a lista JSON (que o `is_array` do PHP aceitava) é recusada de propósito — a Meta
  // entrega sempre `{"object": …, "entry": […]}` (divergência registrada, ARQUITETURA §24).
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 400, body: WEBHOOK_RESPONSES.invalidBody };
  }
  try {
    // O evento traz texto de terceiros (comentário, @ de quem comentou): o job some do Redis ao
    // terminar; o registro fica só na auditoria (365 dias, INSTAGRAM-394).
    await enqueue(
      JobName.ProcessInstagramWebhook,
      { payload: payload as Record<string, unknown> },
      { removeOnComplete: true, removeOnFail: { age: 7 * 24 * 3600 } },
    );
  } catch (error) {
    if (error instanceof ServiceUnavailableError) {
      return { status: 503, body: WEBHOOK_RESPONSES.unavailable };
    }
    throw error;
  }
  return { status: 200, body: WEBHOOK_RESPONSES.received };
}

function idText(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

/** Profundidade máxima limpa (os eventos da Meta têm 4 ou 5 níveis). */
const CLEAN_MAX_DEPTH = 32;

/**
 * Texto de terceiros do evento (comentário, @ de quem comentou, nomes de campo) sem NUL, sem
 * os demais controles C0 (tabulação e quebra de linha ficam) e sem os controles de direção
 * (`cleanMultilineText`), em valores e chaves, a qualquer profundidade. O Postgres recusa o
 * NUL em `text` e o `\u0000` em `jsonb`: sem isto a consulta da conta e a auditoria falhavam
 * e o job perdia o evento. A assinatura já foi conferida sobre o corpo bruto.
 */
export function cleanWebhookValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return cleanMultilineText(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (depth >= CLEAN_MAX_DEPTH) {
    // Aninhamento além do que a Meta manda: descartado, não gravado pela metade.
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cleanWebhookValue(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[cleanMultilineText(key)] = cleanWebhookValue(item, depth + 1);
  }
  return out;
}

/**
 * Processa um evento no worker (INSTAGRAM-130, INSTAGRAM-236, INSTAGRAM-357, INSTAGRAM-394):
 * para cada `entry`, a conta por `external_id = entry.id` (qualquer plataforma, sem as
 * desconectadas, no contexto de sistema); para cada item de `changes` (sem `changes`, um item
 * `desconhecido` com o próprio `entry`), log e auditoria. Nada mais (nenhum dado de cliente
 * nasce de um evento sem tela). Devolve quantos eventos registrou.
 */
export async function processInstagramWebhook(
  rawPayload: Record<string, unknown>,
  logger: Logger = log,
): Promise<number> {
  const payload = cleanWebhookValue(rawPayload) as Record<string, unknown>;
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  const ctx = systemContext();
  let recorded = 0;
  for (const raw of entries) {
    const entry = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const externalId = idText(entry.id);
    const [account] =
      externalId === ''
        ? []
        : await getDb()
            .select({ id: socialAccounts.id })
            .from(socialAccounts)
            .where(
              and(
                eq(socialAccounts.externalId, externalId),
                isNull(socialAccounts.deletedAt),
                tenantScope(ctx, socialAccounts.clientId),
              ),
            )
            .limit(1);
    const changes =
      Array.isArray(entry.changes) && entry.changes.length > 0
        ? entry.changes
        : [{ field: 'desconhecido', value: entry }];
    for (const rawChange of changes) {
      const change =
        rawChange !== null && typeof rawChange === 'object'
          ? (rawChange as Record<string, unknown>)
          : {};
      const field = idText(change.field) || 'desconhecido';
      const value = change.value ?? null;
      logger.info(
        {
          campo: field,
          external_id: externalId,
          social_account_id: account?.id ?? null,
          valor: value,
        },
        'Webhook do Instagram recebido',
      );
      await recordActivity({
        logName: 'webhook',
        description: `Evento ${field} do Instagram recebido`,
        event: `instagram.${field}`,
        subject: account === undefined ? null : { type: MorphType.SocialAccount, id: account.id },
        properties: { external_id: externalId, valor: value },
      });
      recorded += 1;
    }
  }
  return recorded;
}

/**
 * O job `process-instagram-webhook` traz evento de uma destas contas (`entry[].id` =
 * `social_accounts.external_id`)? O evento guarda texto de terceiros sobre a conta (comentário,
 * @ de quem comentou).
 */
export function webhookJobMentionsAccounts(
  data: unknown,
  externalIds: ReadonlySet<string>,
): boolean {
  const payload = (data as { payload?: unknown } | null)?.payload;
  const entries =
    payload !== null && typeof payload === 'object'
      ? (payload as { entry?: unknown }).entry
      : undefined;
  return (
    Array.isArray(entries) &&
    entries.some(
      (entry) =>
        entry !== null &&
        typeof entry === 'object' &&
        externalIds.has(idText((entry as { id?: unknown }).id)),
    )
  );
}

/**
 * Exclusão LGPD (ARQUITETURA §30; revisão E4): tira da fila `default` os eventos ainda não
 * processados ou falhos (7 dias) das contas do cliente excluído (os concluídos já saem do Redis ao
 * terminar). Sem isso, o "Tentar de novo" gravava depois da exclusão a auditoria do evento — sem
 * conta, com o comentário — por 365 dias. O evento que chega depois da exclusão continua registrado
 * como o de conta desconhecida, como no Laravel (INSTAGRAM-130; §30). Devolve quantos saíram; Redis
 * fora lança.
 */
export async function purgeAccountWebhookJobs(
  externalIds: ReadonlySet<string>,
  logger: Logger,
): Promise<number> {
  if (externalIds.size === 0) {
    return 0;
  }
  return removeQueuedJobs(
    QueueName.Default,
    (job) =>
      job.name === JobName.ProcessInstagramWebhook &&
      webhookJobMentionsAccounts(job.data, externalIds),
    logger,
    'Exclusão LGPD: evento do Instagram não saiu da fila',
  );
}
