import 'server-only';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { publishingQuotas } from '@/server/db/schema';
import type { PublisherAccount, SocialPublisher } from '@/server/integrations/instagram/publisher';
import { getRedis, whenRedisReady } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import type { Logger } from '@/server/lib/logger';
import { truncateToMinute } from '@/shared/rules/datetime';
import {
  isQuotaExhausted,
  nextFreeWindowStart,
  PUBLISHING_ENGINE,
  type PublishingLimit,
} from '@/shared/rules/publishing';

/**
 * Cota de publicação (`PublishingQuotaGuard`, INSTAGRAM-111 a INSTAGRAM-116; Adaptações para a
 * VPS, item 10): 50 publicações por conta a cada 24 h. A consulta à API também gasta chamada,
 * então a leitura fica 5 min no Redis (`{REDIS_PREFIX}:publishing-limit:{social_account_id}`,
 * só números: nada de token). `publishing_quotas` é o espelho local — uma linha por janela
 * observada, atualizada a cada consulta — e é o que a tela "Saúde das integrações" mostra.
 * Com a cota esgotada, a janela começa no instante da observação (a cota é deslizante: só 24 h
 * depois há vaga garantida).
 *
 * Como no Laravel, o motor **não reserva** vaga (INSTAGRAM-374): vários posts da mesma conta
 * no mesmo intervalo passam pela checagem com o mesmo número, e quem barra o excedente é a
 * própria API (ARQUITETURA, seção 25, "Decisões").
 */

export type QuotaWindowRow = typeof publishingQuotas.$inferSelect;

/** Chave do cache da leitura (com o prefixo do Redis do ambiente). */
export function quotaCacheKey(socialAccountId: number): string {
  return `${getEnv().REDIS_PREFIX}:publishing-limit:${socialAccountId}`;
}

interface CachedLimit {
  quota_usage: number;
  quota_total: number;
  quota_duration: number;
}

async function readCache(key: string, logger: Logger): Promise<PublishingLimit | null> {
  try {
    const redis = getRedis();
    await whenRedisReady(redis);
    const raw = await redis.get(key);
    if (raw === null) {
      return null;
    }
    const data = JSON.parse(raw) as CachedLimit;
    return {
      quotaUsage: Number(data.quota_usage),
      quotaTotal: Number(data.quota_total),
      quotaDurationSeconds: Number(data.quota_duration),
    };
  } catch (error) {
    logger.warn({ err: error }, 'Publicação: cache da cota indisponível; consultando a API');
    return null;
  }
}

async function writeCache(key: string, limit: PublishingLimit, logger: Logger): Promise<void> {
  try {
    const redis = getRedis();
    await whenRedisReady(redis);
    const data: CachedLimit = {
      quota_usage: limit.quotaUsage,
      quota_total: limit.quotaTotal,
      quota_duration: limit.quotaDurationSeconds,
    };
    await redis.set(key, JSON.stringify(data), 'EX', PUBLISHING_ENGINE.quotaCacheTtlSeconds);
  } catch (error) {
    logger.warn({ err: error }, 'Publicação: não foi possível guardar a cota no cache');
  }
}

/** Apaga a leitura em cache da conta (ao publicar: a próxima checagem lê da API). */
export async function forgetQuotaCache(socialAccountId: number, logger: Logger): Promise<void> {
  try {
    const redis = getRedis();
    await whenRedisReady(redis);
    await redis.del(quotaCacheKey(socialAccountId));
  } catch (error) {
    logger.warn({ err: error }, 'Publicação: não foi possível apagar a cota do cache');
  }
}

/** Janela corrente: a de `window_start` mais recente ainda dentro da duração (INSTAGRAM-112). */
export async function currentQuotaWindow(
  db: DbOrTx,
  socialAccountId: number,
  now: Date,
  durationSeconds: number = PUBLISHING_ENGINE.defaultQuotaDurationSeconds,
): Promise<QuotaWindowRow | null> {
  const [window] = await db
    .select()
    .from(publishingQuotas)
    .where(
      and(
        eq(publishingQuotas.socialAccountId, socialAccountId),
        gt(publishingQuotas.windowStart, new Date(now.getTime() - durationSeconds * 1000)),
      ),
    )
    .orderBy(desc(publishingQuotas.windowStart))
    .limit(1);
  return window ?? null;
}

/**
 * Espelho local (INSTAGRAM-113): cota esgotada e janela corrente inexistente ou não esgotada →
 * janela nova em agora (início do minuto); janela esgotada já aberta é reaproveitada; sem
 * janela nas últimas 24 h → janela nova. Grava `used_count`, `quota_total` e `checked_at`.
 */
export async function recordQuotaMirror(
  db: DbOrTx,
  socialAccountId: number,
  limit: PublishingLimit,
  now: Date,
): Promise<QuotaWindowRow> {
  let window = await currentQuotaWindow(db, socialAccountId, now, limit.quotaDurationSeconds);
  if (
    isQuotaExhausted(limit) &&
    (window === null ||
      !isQuotaExhausted({ quotaUsage: window.usedCount, quotaTotal: window.quotaTotal }))
  ) {
    window = null;
  }
  const windowStart = window?.windowStart ?? truncateToMinute(now);
  const [saved] = await db
    .insert(publishingQuotas)
    .values({
      socialAccountId,
      windowStart,
      usedCount: limit.quotaUsage,
      quotaTotal: limit.quotaTotal,
      checkedAt: now,
    })
    .onConflictDoUpdate({
      target: [publishingQuotas.socialAccountId, publishingQuotas.windowStart],
      set: {
        usedCount: limit.quotaUsage,
        quotaTotal: limit.quotaTotal,
        checkedAt: now,
        updatedAt: now,
      },
    })
    .returning();
  if (saved === undefined) {
    throw new Error('Não foi possível gravar o espelho da cota.');
  }
  return saved;
}

/**
 * Lê a cota (cache de 5 min; a consulta à API grava o cache) e atualiza o espelho local
 * (`check`, INSTAGRAM-111). Erro da API sobe para o tratador de falhas (etapa `quota`).
 */
export async function checkQuota(
  db: DbOrTx,
  input: { socialAccountId: number; account: PublisherAccount },
  deps: { publisher: SocialPublisher; now: Date; logger: Logger },
): Promise<PublishingLimit> {
  const key = quotaCacheKey(input.socialAccountId);
  let limit = await readCache(key, deps.logger);
  if (limit === null) {
    limit = await deps.publisher.publishingLimit(input.account);
    await writeCache(key, limit, deps.logger);
  }
  await recordQuotaMirror(db, input.socialAccountId, limit, deps.now);
  return limit;
}

/** Próxima janela livre da conta (INSTAGRAM-114), para onde o post é reagendado. */
export async function quotaNextFreeWindow(
  db: DbOrTx,
  socialAccountId: number,
  limit: PublishingLimit,
  now: Date,
): Promise<Date> {
  const window = await currentQuotaWindow(db, socialAccountId, now, limit.quotaDurationSeconds);
  return nextFreeWindowStart(window?.windowStart ?? null, now, limit.quotaDurationSeconds);
}

/**
 * Uma publicação saiu (`consume`, INSTAGRAM-115): o `used_count` da janela corrente sobe 1
 * (se houver janela; a janela procurada é a das 24 h fixas, como no Laravel, INSTAGRAM-354). O
 * cache é apagado por `forgetQuotaCache`, depois do commit.
 */
export async function consumeQuota(db: DbOrTx, socialAccountId: number, now: Date): Promise<void> {
  const window = await currentQuotaWindow(db, socialAccountId, now);
  if (window !== null) {
    await db
      .update(publishingQuotas)
      .set({ usedCount: sql`${publishingQuotas.usedCount} + 1`, updatedAt: now })
      .where(eq(publishingQuotas.id, window.id));
  }
}
