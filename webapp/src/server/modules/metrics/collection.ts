import 'server-only';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, gte, isNotNull, isNull } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import { metricsAccountDaily, metricsPost, posts, socialAccounts } from '@/server/db/schema';
import { getSocialInsights, InstagramApiError } from '@/server/integrations/instagram';
import type { InsightsAccount, SocialInsights } from '@/server/integrations/instagram/insights';
import {
  type EnqueueItem,
  enqueueMany,
  getRedis,
  JobName,
  whenRedisReady,
  withTimeout,
} from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import type { Logger } from '@/server/lib/logger';
import { readSecretColumn } from '@/server/modules/instagram/tokens';
import { ConnectionStatus, PostStatus, SocialPlatform } from '@/shared/enums';
import { addUtcDays, engagementRateOf, utcDay } from '@/shared/rules/metrics';
import { accountHandle } from '@/shared/rules/posts';

/**
 * Coleta diária de métricas (`metrics:sync-accounts`/`metrics:sync-posts` e
 * `SyncAccountMetricsJob`/`SyncPostMetricsJob` do Laravel, METRICAS-023 a METRICAS-029,
 * METRICAS-153 a METRICAS-162; ARQUITETURA, seção 27). Roda no worker, com o contexto de
 * sistema explícito:
 *
 * - `dispatchAccountMetrics` (agendador `coletar-metricas-contas`, 04:10 UTC): um job
 *   `sync-account-metrics` por conta do Instagram conectada e não desconectada, em ordem de id,
 *   com o dia de ontem (UTC), "o único já fechado";
 * - `dispatchPostMetrics` (`coletar-metricas-posts`, 04:40 UTC): um job `sync-post-metrics` por
 *   post publicado nos últimos 30 dias (instante exato), com `external_post_id` e conta
 *   conectada, do mais recente ao mais antigo, até 200 por execução (protege a cota da Meta);
 * - `syncAccountMetrics` / `syncPostMetrics`: chamam a API **fora** da transação e gravam por
 *   upsert pela chave única (`(social_account_id, date)` e `(post_id, collected_at)`, o
 *   `collected_at` no início do dia UTC): rodar de novo no mesmo dia, ou duas coletas ao mesmo
 *   tempo, atualizam a mesma linha, nunca duplicam.
 *
 * Erros da API: 190 (token) e 10 (permissão) marcam a conta `expired` com a mensagem acionável
 * (o 10 de uma mídia só depois de a conta também negar: `mediaFailureOutcome`, METRICAS-300) —
 * por UPDATE condicional (ainda conectada, não desconectada e com o mesmo token lido: um 190 que
 * chega depois de alguém reconectar não marca a conta nova), com a auditoria `updated` e
 * **sem** aviso, como o Laravel ("o motor de publicação já avisa o gestor", METRICAS-259) e
 * como o motor da Fase C (INSTAGRAM-351). Qualquer erro da API só vai para o log ("Métricas:
 * coleta … falhou"), sem gravar métrica e sem nova tentativa (uma tentativa na fila). Exceção
 * que não é da API derruba o job (o worker registra), como no Laravel (METRICAS-290). Nenhum
 * token vai para log, payload de job ou `raw`.
 */

export interface CollectionDeps {
  now: Date;
  logger: Logger;
  /** Leitura de métricas (os testes trocam só o `fetch`; o padrão é o do Instagram). */
  insights?: SocialInsights;
}

function insightsOf(deps: CollectionDeps): SocialInsights {
  return deps.insights ?? getSocialInsights({ logger: deps.logger, now: () => deps.now });
}

/** Lotes do `addBulk` (um MULTI por lote). */
const ENQUEUE_CHUNK = 500;

async function enqueueInChunks(items: readonly EnqueueItem[]): Promise<void> {
  for (let start = 0; start < items.length; start += ENQUEUE_CHUNK) {
    await enqueueMany(items.slice(start, start + ENQUEUE_CHUNK));
  }
}

// ---------------------------------------------------------------------------
// Despachantes

export interface DispatchSummary {
  queued: number;
  /** Linhas da saída do comando do Laravel (vão para o log e para o resultado do job). */
  lines: string[];
  summary: string;
}

/**
 * Enfileira a coleta do dia `day` (padrão: ontem, UTC) de cada conta do Instagram conectada e
 * não desconectada, em ordem de id (METRICAS-093, METRICAS-156, METRICAS-157). A coleta não
 * olha o status do cliente (METRICAS-279).
 */
export async function dispatchAccountMetrics(options: {
  now: Date;
  logger: Logger;
  day?: string;
}): Promise<DispatchSummary> {
  const day = options.day ?? addUtcDays(utcDay(options.now), -1);
  const accounts = await getDb()
    .select({
      id: socialAccounts.id,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
    })
    .from(socialAccounts)
    .where(
      and(
        tenantScope(systemContext(), socialAccounts.clientId),
        eq(socialAccounts.platform, SocialPlatform.Instagram),
        eq(socialAccounts.connectionStatus, ConnectionStatus.Connected),
        isNull(socialAccounts.deletedAt),
      ),
    )
    .orderBy(asc(socialAccounts.id));
  await enqueueInChunks(
    accounts.map((account) => ({
      name: JobName.SyncAccountMetrics,
      payload: { socialAccountId: account.id, date: day },
    })),
  );
  const lines = accounts.map(
    (account) => `${accountHandle(account)}: coleta de ${day} enfileirada.`,
  );
  const summary = `${accounts.length} conta(s) enfileirada(s) para ${day}.`;
  options.logger.info({ linhas: lines, dia: day }, summary);
  return { queued: accounts.length, lines, summary };
}

export const POST_METRICS_DEFAULTS = Object.freeze({ days: 30, limit: 200 });

/**
 * Enfileira a coleta dos posts publicados nos últimos `days` dias (instante exato), com
 * `external_post_id`, conta conectada e não desconectada, post não excluído; do mais recente
 * ao mais antigo, até `limit` (METRICAS-094, METRICAS-160, METRICAS-197, METRICAS-198: sem
 * filtrar a plataforma da conta, como no Laravel).
 */
export async function dispatchPostMetrics(options: {
  now: Date;
  logger: Logger;
  days?: number;
  limit?: number;
}): Promise<DispatchSummary> {
  const days = Math.max(1, Math.trunc(options.days ?? POST_METRICS_DEFAULTS.days));
  const limit = Math.max(1, Math.trunc(options.limit ?? POST_METRICS_DEFAULTS.limit));
  const since = new Date(options.now.getTime() - days * 86_400_000);
  const rows = await getDb()
    .select({ id: posts.id })
    .from(posts)
    .innerJoin(
      socialAccounts,
      and(
        eq(socialAccounts.id, posts.socialAccountId),
        eq(socialAccounts.connectionStatus, ConnectionStatus.Connected),
        isNull(socialAccounts.deletedAt),
      ),
    )
    .where(
      and(
        tenantScope(systemContext(), posts.clientId),
        eq(posts.status, PostStatus.Published),
        isNotNull(posts.externalPostId),
        gte(posts.publishedAt, since),
        isNull(posts.deletedAt),
      ),
    )
    .orderBy(desc(posts.publishedAt), desc(posts.id))
    .limit(limit);
  await enqueueInChunks(
    rows.map((row) => ({ name: JobName.SyncPostMetrics, payload: { postId: row.id } })),
  );
  const summary = `${rows.length} post(s) enfileirado(s) para coleta.`;
  options.logger.info({ dias: days, limite: limit }, summary);
  return { queued: rows.length, lines: [], summary };
}

// ---------------------------------------------------------------------------
// Falhas

/** A conta como foi lida antes da chamada (o token cifrado é a "versão" da conexão). */
interface LoadedAccount {
  id: number;
  clientId: number;
  externalId: string;
  username: string | null;
  displayName: string | null;
  accessToken: string | null;
}

function insightsAccount(account: LoadedAccount): InsightsAccount {
  return {
    externalId: account.externalId,
    accessToken: readSecretColumn(account.accessToken),
    handle: accountHandle(account),
  };
}

/**
 * 190 ou 10: a conta vira `expired` com a mensagem acionável (METRICAS-028, METRICAS-086,
 * METRICAS-087, METRICAS-275), se ainda está conectada, não desconectada e com o mesmo token
 * lido antes da chamada. Auditoria `updated` sem causador; nenhum aviso (METRICAS-259).
 * Devolve `true` quando marcou.
 */
async function markAccountExpired(
  account: LoadedAccount,
  error: InstagramApiError,
  now: Date,
): Promise<boolean> {
  return withTransaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(socialAccounts)
      .where(
        and(
          tenantScope(systemContext(), socialAccounts.clientId),
          eq(socialAccounts.id, account.id),
        ),
      )
      .for('update')
      .limit(1);
    if (
      current === undefined ||
      current.deletedAt !== null ||
      current.connectionStatus !== ConnectionStatus.Connected ||
      current.accessToken !== account.accessToken
    ) {
      return false;
    }
    const [marked] = await tx
      .update(socialAccounts)
      .set({
        connectionStatus: ConnectionStatus.Expired,
        lastError: error.actionableMessage(),
        updatedAt: now,
      })
      .where(eq(socialAccounts.id, current.id))
      .returning();
    if (marked === undefined) {
      return false;
    }
    await auditModelChange(
      {
        model: 'SocialAccount',
        event: 'updated',
        subjectId: current.id,
        before: current,
        after: marked,
      },
      tx,
    );
    return true;
  });
}

type FailureOutcome = 'expired' | 'superseded' | 'failed';

async function failureOutcome(
  account: LoadedAccount,
  error: InstagramApiError,
  now: Date,
): Promise<FailureOutcome> {
  if (error.isTokenInvalid() || error.isPermissionDenied()) {
    return (await markAccountExpired(account, error, now)) ? 'expired' : 'superseded';
  }
  return 'failed';
}

// ---------------------------------------------------------------------------
// Permissão de insights confirmada, por conta e dia UTC (METRICAS-300)

/** `{REDIS_PREFIX}:metrics-permission:{social_account_id}:{dia UTC}`. */
export function insightsPermissionKey(accountId: number, now: Date): string {
  return `${getEnv().REDIS_PREFIX}:metrics-permission:${accountId}:${utcDay(now)}`;
}

/** Segundos até o fim do dia UTC de `now` (no mínimo 1): o TTL da confirmação. */
export function secondsUntilEndOfUtcDay(now: Date): number {
  const end = Date.parse(`${utcDay(now)}T23:59:59.999Z`);
  return Math.max(1, Math.ceil((end - now.getTime()) / 1000));
}

/**
 * A confirmação guardada para a conta hoje (UTC), ou `false`. Com o Redis fora do ar, `false`
 * com um aviso no log: a coleta confirma direto, como o cache do resumo calcula direto.
 */
async function permissionConfirmedToday(accountId: number, deps: CollectionDeps): Promise<boolean> {
  try {
    const redis = getRedis();
    await whenRedisReady(redis, 500);
    return (
      (await withTimeout(redis.get(insightsPermissionKey(accountId, deps.now)), 1_000)) === '1'
    );
  } catch (error) {
    deps.logger.warn(
      { err: error, social_account_id: accountId },
      'Memória da permissão de insights indisponível; confirmando direto com a conta.',
    );
    return false;
  }
}

/** Guarda que a conta respondeu aos insights hoje (até o fim do dia UTC). Falha só vai para o log. */
async function rememberPermissionToday(accountId: number, deps: CollectionDeps): Promise<void> {
  try {
    const redis = getRedis();
    await whenRedisReady(redis, 500);
    await withTimeout(
      redis.set(
        insightsPermissionKey(accountId, deps.now),
        '1',
        'EX',
        secondsUntilEndOfUtcDay(deps.now),
      ),
      1_000,
    );
  } catch (error) {
    deps.logger.warn(
      { err: error, social_account_id: accountId },
      'Não foi possível guardar a permissão de insights confirmada.',
    );
  }
}

type PermissionCheck = { denied: InstagramApiError | null; transient: boolean };

/**
 * Confirmações em andamento neste processo: dois jobs de post da mesma conta ao mesmo tempo
 * (concorrência 2 da fila `metrics`) esperam a mesma chamada em vez de fazer duas.
 */
const inFlightConfirmations = new Map<string, Promise<PermissionCheck>>();

async function checkInsightsPermission(
  account: LoadedAccount,
  target: InsightsAccount,
  deps: CollectionDeps,
): Promise<PermissionCheck> {
  if (await permissionConfirmedToday(account.id, deps)) {
    return { denied: null, transient: false };
  }
  // A conta reconectada no meio (outro token) não aproveita a confirmação em andamento; o token
  // entra só como hash, nem na memória a chave o carrega.
  const tokenHash = createHash('sha256')
    .update(account.accessToken ?? '')
    .digest('hex')
    .slice(0, 16);
  const key = `${insightsPermissionKey(account.id, deps.now)}:${tokenHash}`;
  let pending = inFlightConfirmations.get(key);
  if (pending === undefined) {
    pending = (async (): Promise<PermissionCheck> => {
      try {
        await insightsOf(deps).confirmInsightsPermission(target, addUtcDays(utcDay(deps.now), -1));
      } catch (error) {
        if (!(error instanceof InstagramApiError)) {
          throw error;
        }
        const denied = error.isTokenInvalid() || error.isPermissionDenied();
        return { denied: denied ? error : null, transient: !denied };
      }
      await rememberPermissionToday(account.id, deps);
      return { denied: null, transient: false };
    })().finally(() => inFlightConfirmations.delete(key));
    inFlightConfirmations.set(key, pending);
  }
  return pending;
}

/**
 * Falha nos insights de **uma mídia** (divergência, METRICAS-300). O 190 marca a conta como
 * qualquer outro. O 10, não de cara: a Meta já usou o 10 em mídia por motivo da própria mídia
 * ("Not enough viewers for the media to show insights"), e Stories entram na janela de 30 dias;
 * no Laravel isso parava a coleta e a publicação da conta inteira até alguém reconectar. Antes
 * de marcar, confere a permissão com **uma** chamada aos insights da conta (`reach` do dia de
 * ontem UTC; nada é gravado), e só uma vez por conta e dia UTC: a conta que respondeu fica
 * guardada no Redis até o fim do dia UTC (a coleta da conta das 04:10, que já leu os insights,
 * também guarda), e os outros posts dela com o 10 no mesmo dia não chamam de novo. Se a conta
 * também nega (10 ou 190), marca com esse erro, como no Laravel; se responde, a falha é só do
 * post; se a confirmação falha por outro motivo, só o log (o post seguinte tenta de novo).
 */
async function mediaFailureOutcome(
  account: LoadedAccount,
  target: InsightsAccount,
  error: InstagramApiError,
  deps: CollectionDeps,
): Promise<{ outcome: FailureOutcome; accountPermission?: 'confirmada' | 'negada' | 'falhou' }> {
  if (!error.isPermissionDenied()) {
    return { outcome: await failureOutcome(account, error, deps.now) };
  }
  const check = await checkInsightsPermission(account, target, deps);
  if (check.denied !== null) {
    return {
      outcome: await failureOutcome(account, check.denied, deps.now),
      accountPermission: 'negada',
    };
  }
  return { outcome: 'failed', accountPermission: check.transient ? 'falhou' : 'confirmada' };
}

// ---------------------------------------------------------------------------
// Coleta de uma conta

export type CollectionOutcome =
  /** Métricas gravadas. */
  | 'collected'
  /** Nada a fazer: conta/post inexistente, desconectado, que precisa reconectar ou não publicado. */
  | 'skipped'
  /** 190/10: a conta foi marcada como expirada. */
  | 'expired'
  /** 190/10, mas a conta mudou durante a chamada (reconectada, desconectada): nada marcado. */
  | 'superseded'
  /** Outro erro da API: só o log. */
  | 'failed'
  /** O registro sumiu (ou o post saiu de "Publicado") entre a chamada e a gravação. */
  | 'gone';

const accountColumns = {
  id: socialAccounts.id,
  clientId: socialAccounts.clientId,
  externalId: socialAccounts.externalId,
  username: socialAccounts.username,
  displayName: socialAccounts.displayName,
  accessToken: socialAccounts.accessToken,
  connectionStatus: socialAccounts.connectionStatus,
};

/**
 * Coleta o dia `date` (UTC, 'AAAA-MM-DD') de uma conta (METRICAS-023 a METRICAS-025,
 * METRICAS-158, METRICAS-159): snapshot (seguidores e seguindo **de agora**, METRICAS-024) e
 * insights do dia; grava ou atualiza a linha `(conta, dia)` com o `raw` e marca
 * `last_synced_at`. Conta inexistente, desconectada ou que precisa reconectar → nada.
 */
export async function syncAccountMetrics(
  input: { socialAccountId: number; date: string },
  deps: CollectionDeps,
): Promise<CollectionOutcome> {
  const { now, logger } = deps;
  const [account] = await getDb()
    .select(accountColumns)
    .from(socialAccounts)
    .where(
      and(
        tenantScope(systemContext(), socialAccounts.clientId),
        eq(socialAccounts.id, input.socialAccountId),
        isNull(socialAccounts.deletedAt),
      ),
    )
    .limit(1);
  if (account === undefined || account.connectionStatus !== ConnectionStatus.Connected) {
    return 'skipped';
  }

  const target = insightsAccount(account);
  const insights = insightsOf(deps);
  let snapshot: Awaited<ReturnType<SocialInsights['accountSnapshot']>>;
  let daily: Awaited<ReturnType<SocialInsights['accountDailyInsights']>>;
  try {
    // Mesmo bloco, como no Laravel: falhou um, não grava nada (METRICAS-029).
    snapshot = await insights.accountSnapshot(target);
    daily = await insights.accountDailyInsights(target, input.date);
  } catch (error) {
    if (!(error instanceof InstagramApiError)) {
      throw error;
    }
    const outcome = await failureOutcome(account, error, now);
    logger.warn(
      {
        conta: target.handle,
        client_id: account.clientId,
        dia: input.date,
        permanente: error.isPermanent(),
        erro: error.message,
        resultado: outcome,
      },
      'Métricas: coleta da conta falhou',
    );
    return outcome;
  }

  const values = {
    followers: snapshot.followers,
    follows: snapshot.follows,
    reach: daily.reach,
    impressions: daily.impressions,
    profileViews: daily.profileViews,
    websiteClicks: daily.websiteClicks,
    raw: { snapshot: snapshot.raw, ...daily.raw },
  };
  const outcome = await withTransaction(async (tx) => {
    // FOR KEY SHARE: a conta não some (exclusão definitiva) até a gravação terminar.
    const [locked] = await tx
      .select({ id: socialAccounts.id, deletedAt: socialAccounts.deletedAt })
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.id, account.id),
          tenantScope(systemContext(), socialAccounts.clientId),
        ),
      )
      .for('key share')
      .limit(1);
    if (locked === undefined) {
      return 'gone' as const;
    }
    await tx
      .insert(metricsAccountDaily)
      .values({ socialAccountId: account.id, date: input.date, ...values })
      .onConflictDoUpdate({
        target: [metricsAccountDaily.socialAccountId, metricsAccountDaily.date],
        set: { ...values, updatedAt: now },
      });
    if (locked.deletedAt === null) {
      await tx
        .update(socialAccounts)
        .set({ lastSyncedAt: now, updatedAt: now })
        .where(eq(socialAccounts.id, account.id));
    }
    return 'collected' as const;
  });
  if (outcome === 'collected') {
    // A conta acabou de responder aos insights: os posts dela com o 10 hoje não confirmam de
    // novo (METRICAS-300).
    await rememberPermissionToday(account.id, deps);
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// Coleta de um post

/** Início do dia UTC de `now`: o `collected_at` da coleta (um ponto por post e dia, METRICAS-026). */
export function collectedAtOf(now: Date): Date {
  return new Date(`${utcDay(now)}T00:00:00.000Z`);
}

/**
 * Coleta as métricas de um post publicado (METRICAS-026, METRICAS-027, METRICAS-161,
 * METRICAS-162): campos e insights da mídia, a taxa de engajamento calculada e o `raw`; uma
 * linha por post e dia de coleta. Nada a fazer com o post inexistente, excluído, fora de
 * "Publicado", sem `external_post_id`, ou com a conta inexistente, desconectada ou que precisa
 * reconectar (METRICAS-224, METRICAS-225). Post que sai de "Publicado" ou é excluído durante a
 * chamada não ganha a linha (`gone`).
 */
export async function syncPostMetrics(
  input: { postId: number },
  deps: CollectionDeps,
): Promise<CollectionOutcome> {
  const { now, logger } = deps;
  const [row] = await getDb()
    .select({
      postId: posts.id,
      status: posts.status,
      type: posts.type,
      externalPostId: posts.externalPostId,
      account: accountColumns,
    })
    .from(posts)
    .leftJoin(
      socialAccounts,
      and(eq(socialAccounts.id, posts.socialAccountId), isNull(socialAccounts.deletedAt)),
    )
    .where(
      and(
        tenantScope(systemContext(), posts.clientId),
        eq(posts.id, input.postId),
        isNull(posts.deletedAt),
      ),
    )
    .limit(1);
  if (
    row === undefined ||
    row.status !== PostStatus.Published ||
    row.externalPostId === null ||
    row.account === null ||
    row.account.connectionStatus !== ConnectionStatus.Connected
  ) {
    return 'skipped';
  }
  const account = row.account;
  const target = insightsAccount(account);

  let media: Awaited<ReturnType<SocialInsights['mediaInsights']>>;
  try {
    media = await insightsOf(deps).mediaInsights(target, {
      externalPostId: row.externalPostId,
      type: row.type,
    });
  } catch (error) {
    if (!(error instanceof InstagramApiError)) {
      throw error;
    }
    // O 10 vindo da mídia só marca a conta se a conta também negar (METRICAS-300).
    const { outcome, accountPermission } = await mediaFailureOutcome(account, target, error, deps);
    logger.warn(
      {
        post_id: row.postId,
        conta: target.handle,
        permanente: error.isPermanent(),
        erro: error.message,
        resultado: outcome,
        ...(accountPermission === undefined ? {} : { permissao_da_conta: accountPermission }),
      },
      'Métricas: coleta do post falhou',
    );
    return outcome;
  }

  const engagementRate = engagementRateOf(media);
  if (engagementRate === null && media.reach !== null && media.reach > 0) {
    logger.warn(
      { post_id: row.postId, alcance: media.reach },
      'Métricas: taxa de engajamento acima do que a coluna guarda; gravada como indisponível',
    );
  }
  const collectedAt = collectedAtOf(now);
  const values = {
    reach: media.reach,
    impressions: media.impressions,
    likes: media.likes,
    comments: media.comments,
    saves: media.saves,
    shares: media.shares,
    videoViews: media.videoViews,
    engagementRate,
    raw: media.raw,
  };
  return withTransaction(async (tx) => {
    // FOR KEY SHARE: o post não some até a gravação; e ele continua publicado e não excluído.
    const [locked] = await tx
      .select({ id: posts.id, status: posts.status, deletedAt: posts.deletedAt })
      .from(posts)
      .where(and(eq(posts.id, row.postId), tenantScope(systemContext(), posts.clientId)))
      .for('key share')
      .limit(1);
    if (
      locked === undefined ||
      locked.deletedAt !== null ||
      locked.status !== PostStatus.Published
    ) {
      return 'gone' as const;
    }
    await tx
      .insert(metricsPost)
      .values({ postId: row.postId, collectedAt, ...values })
      .onConflictDoUpdate({
        target: [metricsPost.postId, metricsPost.collectedAt],
        set: { ...values, updatedAt: now },
      });
    return 'collected' as const;
  });
}
