import 'server-only';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm';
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
import {
  INSIGHTS_PERMISSION_MISSING_LOG,
  INSIGHTS_SCOPE,
  insightsScopeMissing,
} from '@/shared/rules/integrations';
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
 * Erros da API: só o 190 (token inválido, revogado ou ausente) marca a conta `expired` com a
 * mensagem acionável — por UPDATE condicional (ainda conectada, não desconectada e com o mesmo
 * token lido: um 190 que chega depois de alguém reconectar não marca a conta nova), com a
 * auditoria `updated` e **sem** aviso, como o Laravel ("o motor de publicação já avisa o gestor",
 * METRICAS-259) e como o motor da Fase C (INSTAGRAM-351).
 *
 * **Permissão de métricas (divergência do Laravel, ARQUITETURA §27):** os insights exigem
 * `instagram_business_manage_insights`, que para contas de clientes depende de Advanced Access
 * (App Review). Sem ela a Meta responde o código 10, que **não** diz nada sobre o token: o
 * Laravel tratava o 10 como o 190 e toda conta conectada virava "precisa reconectar" na primeira
 * coleta, parando também a publicação (e reconectar não resolvia, porque o escopo nem era
 * pedido). Aqui:
 *
 * - conta cujas permissões gravadas (`social_accounts.scopes`) são uma lista **sem** o escopo de
 *   métricas: nenhuma chamada de insights (`skipped`), com o aviso acionável no log; o despachante
 *   de posts nem a enfileira (os 200 por execução ficam para quem tem a permissão). A coleta da
 *   conta ainda chama o snapshot (`GET /{ig-user-id}`, só `instagram_business_basic`) para
 *   conferir o token: o 190 — inclusive o de token ausente ou ilegível (METRICAS-088) — continua
 *   marcando a conta, e nada é gravado. `scopes` nulo (desconhecido: conta gravada sem o registro)
 *   tenta normalmente. A conta importada do Laravel traz as três permissões que ele pedia, sem a
 *   de métricas: fica sem insights até reconectar;
 * - o 10 em qualquer chamada de insights — da conta, da mídia ou da confirmação de METRICAS-300 —
 *   não marca a conta nem afeta a publicação: só o aviso no log (`unavailable`), e a negação fica
 *   guardada no Redis até o fim do dia UTC para aquele token (os outros posts da conta saem sem
 *   chamar, como saíam com a conta expirada, METRICAS-224).
 *
 * Qualquer outro erro da API só vai para o log ("Métricas: coleta … falhou"), sem gravar métrica
 * e sem nova tentativa (uma tentativa na fila). Exceção que não é da API derruba o job (o worker
 * registra), como no Laravel (METRICAS-290). Nenhum token vai para log, payload de job ou `raw`.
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
 * filtrar a plataforma da conta, como no Laravel). Fica de fora o post da conta cujas permissões
 * gravadas sabidamente não têm a de métricas (lista sem o escopo; `null` entra): o job só pularia,
 * e esses posts tomariam as vagas do limite dos que têm a permissão (ARQUITETURA §27).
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
        // A mesma regra de `insightsScopeMissing`: só a lista sem o escopo fica de fora.
        sql`(${socialAccounts.scopes} is null or jsonb_typeof(${socialAccounts.scopes}) <> 'array' or ${socialAccounts.scopes} @> ${JSON.stringify([INSIGHTS_SCOPE])}::jsonb)`,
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
  /** Permissões gravadas na conexão (`null`: desconhecidas). */
  scopes: unknown;
}

function insightsAccount(account: LoadedAccount): InsightsAccount {
  return {
    externalId: account.externalId,
    accessToken: readSecretColumn(account.accessToken),
    handle: accountHandle(account),
  };
}

/**
 * 190 (token inválido, revogado ou ausente): a conta vira `expired` com a mensagem acionável
 * (METRICAS-028, METRICAS-086, METRICAS-275), se ainda está conectada, não desconectada e com o
 * mesmo token lido antes da chamada. Auditoria `updated` sem causador; nenhum aviso
 * (METRICAS-259). O 10 (permissão) não passa mais por aqui (METRICAS-087, divergência registrada
 * na ARQUITETURA §27). Devolve `true` quando marcou.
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

type FailureOutcome = 'expired' | 'superseded' | 'unavailable' | 'failed';

/**
 * Desfecho de um erro da API na coleta: o 190 marca a conta (se ela não mudou durante a chamada);
 * o 10 é a permissão de métricas que falta — a conta não muda (`unavailable`); o resto só vai
 * para o log (`failed`).
 */
async function failureOutcome(
  account: LoadedAccount,
  error: InstagramApiError,
  now: Date,
): Promise<FailureOutcome> {
  if (error.isTokenInvalid()) {
    return (await markAccountExpired(account, error, now)) ? 'expired' : 'superseded';
  }
  if (error.isPermissionDenied()) {
    return 'unavailable';
  }
  return 'failed';
}

/**
 * O aviso acionável de métricas indisponíveis por falta da permissão (sem token: só o @, o
 * cliente e a mensagem da Meta, que já vem sem segredos).
 */
function logInsightsPermissionMissing(
  deps: CollectionDeps,
  account: LoadedAccount,
  details: Record<string, unknown>,
): void {
  deps.logger.warn(
    { conta: accountHandle(account), client_id: account.clientId, ...details },
    INSIGHTS_PERMISSION_MISSING_LOG,
  );
}

// ---------------------------------------------------------------------------
// Permissão de insights por conta e dia UTC (METRICAS-300)

/** `{REDIS_PREFIX}:metrics-permission:{social_account_id}:{dia UTC}`. */
export function insightsPermissionKey(accountId: number, now: Date): string {
  return `${getEnv().REDIS_PREFIX}:metrics-permission:${accountId}:${utcDay(now)}`;
}

/** Segundos até o fim do dia UTC de `now` (no mínimo 1): o TTL da memória. */
export function secondsUntilEndOfUtcDay(now: Date): number {
  const end = Date.parse(`${utcDay(now)}T23:59:59.999Z`);
  return Math.max(1, Math.ceil((end - now.getTime()) / 1000));
}

/** Valor guardado quando a conta respondeu aos insights hoje. */
const PERMISSION_CONFIRMED = '1';

/**
 * Valor guardado quando a conta negou os insights hoje (código 10) com **este** token: a conta
 * reconectada (outro token, talvez já com a permissão) não herda a negação. O token entra só como
 * hash curto; nem a memória o carrega.
 */
export function insightsPermissionDeniedValue(accessToken: string | null): string {
  const tokenHash = createHash('sha256')
    .update(accessToken ?? '')
    .digest('hex')
    .slice(0, 16);
  return `negada:${tokenHash}`;
}

type PermissionMemory = 'confirmed' | 'denied' | null;

/**
 * O que ficou guardado para a conta hoje (UTC): confirmada, negada para o token atual, ou nada.
 * Com o Redis fora do ar, nada, com um aviso no log (`unavailableMessage`): a coleta segue direto,
 * como o cache do resumo calcula direto.
 */
async function permissionMemoryToday(
  account: LoadedAccount,
  deps: CollectionDeps,
  unavailableMessage: string,
): Promise<PermissionMemory> {
  try {
    const redis = getRedis();
    await whenRedisReady(redis, 500);
    const value = await withTimeout(redis.get(insightsPermissionKey(account.id, deps.now)), 1_000);
    if (value === PERMISSION_CONFIRMED) {
      return 'confirmed';
    }
    return value === insightsPermissionDeniedValue(account.accessToken) ? 'denied' : null;
  } catch (error) {
    deps.logger.warn({ err: error, social_account_id: account.id }, unavailableMessage);
    return null;
  }
}

/** Guarda o valor até o fim do dia UTC. Falha só vai para o log (`failureMessage`). */
async function rememberPermission(
  accountId: number,
  value: string,
  deps: CollectionDeps,
  failureMessage: string,
): Promise<void> {
  try {
    const redis = getRedis();
    await whenRedisReady(redis, 500);
    await withTimeout(
      redis.set(
        insightsPermissionKey(accountId, deps.now),
        value,
        'EX',
        secondsUntilEndOfUtcDay(deps.now),
      ),
      1_000,
    );
  } catch (error) {
    deps.logger.warn({ err: error, social_account_id: accountId }, failureMessage);
  }
}

/** A conta respondeu aos insights hoje. */
async function rememberPermissionToday(accountId: number, deps: CollectionDeps): Promise<void> {
  await rememberPermission(
    accountId,
    PERMISSION_CONFIRMED,
    deps,
    'Não foi possível guardar a permissão de insights confirmada.',
  );
}

/** A conta negou os insights hoje (10), com o token lido antes da chamada. */
async function rememberPermissionDeniedToday(
  account: LoadedAccount,
  deps: CollectionDeps,
): Promise<void> {
  await rememberPermission(
    account.id,
    insightsPermissionDeniedValue(account.accessToken),
    deps,
    'Não foi possível guardar a permissão de insights negada.',
  );
}

type PermissionCheck =
  /** A conta respondeu (agora ou mais cedo hoje): o 10 da mídia era da própria mídia. */
  | { result: 'confirmed' }
  /** A conta também negou (10): falta a permissão de métricas. */
  | { result: 'denied' }
  /** Token inválido (190) na confirmação: marca a conta, como qualquer 190. */
  | { result: 'token-invalid'; error: InstagramApiError }
  /** Outro erro (limite, 5xx, rede): nada se conclui; o post seguinte tenta de novo. */
  | { result: 'transient' };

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
  const memory = await permissionMemoryToday(
    account,
    deps,
    'Memória da permissão de insights indisponível; confirmando direto com a conta.',
  );
  if (memory !== null) {
    return { result: memory };
  }
  // A conta reconectada no meio (outro token) não aproveita a confirmação em andamento.
  const key = `${insightsPermissionKey(account.id, deps.now)}:${insightsPermissionDeniedValue(account.accessToken)}`;
  let pending = inFlightConfirmations.get(key);
  if (pending === undefined) {
    pending = (async (): Promise<PermissionCheck> => {
      try {
        await insightsOf(deps).confirmInsightsPermission(target, addUtcDays(utcDay(deps.now), -1));
      } catch (error) {
        if (!(error instanceof InstagramApiError)) {
          throw error;
        }
        if (error.isTokenInvalid()) {
          return { result: 'token-invalid', error };
        }
        if (error.isPermissionDenied()) {
          await rememberPermissionDeniedToday(account, deps);
          return { result: 'denied' };
        }
        return { result: 'transient' };
      }
      await rememberPermissionToday(account.id, deps);
      return { result: 'confirmed' };
    })().finally(() => inFlightConfirmations.delete(key));
    inFlightConfirmations.set(key, pending);
  }
  return pending;
}

/**
 * Falha nos insights de **uma mídia** (divergência, METRICAS-300). O 190 marca a conta como
 * qualquer outro. O 10 tem dois sentidos: a Meta o usa por motivo da própria mídia ("Not enough
 * viewers for the media to show insights", Story com menos de 5 visualizações) e também quando
 * falta a permissão de métricas. Para separar, confere com **uma** chamada aos insights da conta
 * (`reach` do dia de ontem UTC; nada é gravado), e só uma vez por conta e dia UTC — o resultado
 * fica guardado no Redis até o fim do dia UTC (a coleta da conta das 04:10, que já leu os
 * insights, também guarda). Conta que responde: a falha é só do post. Conta que também nega com
 * o 10: falta a permissão — só o aviso no log (`unavailable`), **sem** marcar a conta (no Laravel,
 * e aqui antes, ela virava "precisa reconectar" e a publicação parava). Conta que responde 190:
 * marca. Confirmação que falha por outro motivo: só o log (o post seguinte tenta de novo).
 */
async function mediaFailureOutcome(
  account: LoadedAccount,
  target: InsightsAccount,
  error: InstagramApiError,
  deps: CollectionDeps,
): Promise<{
  outcome: FailureOutcome;
  accountPermission?: 'confirmada' | 'negada' | 'token inválido' | 'falhou';
}> {
  if (!error.isPermissionDenied()) {
    return { outcome: await failureOutcome(account, error, deps.now) };
  }
  const check = await checkInsightsPermission(account, target, deps);
  switch (check.result) {
    case 'token-invalid':
      return {
        outcome: await failureOutcome(account, check.error, deps.now),
        accountPermission: 'token inválido',
      };
    case 'denied':
      return { outcome: 'unavailable', accountPermission: 'negada' };
    case 'confirmed':
      return { outcome: 'failed', accountPermission: 'confirmada' };
    default:
      return { outcome: 'failed', accountPermission: 'falhou' };
  }
}

// ---------------------------------------------------------------------------
// Coleta de uma conta

export type CollectionOutcome =
  /** Métricas gravadas. */
  | 'collected'
  /**
   * Nada a fazer, sem chamar os insights: conta/post inexistente, desconectado, que precisa
   * reconectar ou não publicado (sem chamada nenhuma); conta cujas permissões gravadas não têm a de
   * métricas (a coleta da conta só confere o token pelo snapshot; a do post não chama nada); ou
   * conta que já negou os insights hoje com o mesmo token (estes dois com o aviso no log).
   */
  | 'skipped'
  /** 190: a conta foi marcada como expirada. */
  | 'expired'
  /** 190, mas a conta mudou durante a chamada (reconectada, desconectada): nada marcado. */
  | 'superseded'
  /** 10: falta a permissão de métricas. Só o aviso no log; a conta e a publicação não mudam. */
  | 'unavailable'
  /** Outro erro da API: só o log. */
  | 'failed'
  /** O registro sumiu (ou o post saiu de "Publicado") entre a chamada e a gravação. */
  | 'gone';

/**
 * Desfecho de um erro na coleta de uma conta (snapshot ou insights do dia). O 190 marca a conta;
 * o 10 guarda a negação até o fim do dia UTC (os posts da conta, mais tarde, saem sem chamar,
 * METRICAS-300) e só avisa no log; o resto só vai para o log. Exceção que não é da API sobe.
 */
async function accountFailureOutcome(
  account: LoadedAccount,
  target: InsightsAccount,
  error: unknown,
  date: string,
  deps: CollectionDeps,
): Promise<CollectionOutcome> {
  if (!(error instanceof InstagramApiError)) {
    throw error;
  }
  const outcome = await failureOutcome(account, error, deps.now);
  if (outcome === 'unavailable') {
    await rememberPermissionDeniedToday(account, deps);
    logInsightsPermissionMissing(deps, account, {
      dia: date,
      motivo: 'o Instagram negou a permissão de métricas (código 10)',
      erro: error.message,
      resultado: outcome,
    });
    return outcome;
  }
  deps.logger.warn(
    {
      conta: target.handle,
      client_id: account.clientId,
      dia: date,
      permanente: error.isPermanent(),
      erro: error.message,
      resultado: outcome,
    },
    'Métricas: coleta da conta falhou',
  );
  return outcome;
}

const accountColumns = {
  id: socialAccounts.id,
  clientId: socialAccounts.clientId,
  externalId: socialAccounts.externalId,
  username: socialAccounts.username,
  displayName: socialAccounts.displayName,
  accessToken: socialAccounts.accessToken,
  connectionStatus: socialAccounts.connectionStatus,
  scopes: socialAccounts.scopes,
};

/**
 * Coleta o dia `date` (UTC, 'AAAA-MM-DD') de uma conta (METRICAS-023 a METRICAS-025,
 * METRICAS-158, METRICAS-159): snapshot (seguidores e seguindo **de agora**, METRICAS-024) e
 * insights do dia; grava ou atualiza a linha `(conta, dia)` com o `raw` e marca
 * `last_synced_at`. Conta inexistente, desconectada ou que precisa reconectar → nada. Conta cujas
 * permissões gravadas não têm a de métricas → só o snapshot, para conferir o token (o 190 marca a
 * conta), nenhuma chamada de insights, nada gravado e o aviso no log. O 10 nos insights → aviso no
 * log e a negação guardada até o fim do dia UTC (os posts dela não chamam), sem marcar a conta.
 */
export async function syncAccountMetrics(
  input: { socialAccountId: number; date: string },
  deps: CollectionDeps,
): Promise<CollectionOutcome> {
  const { now } = deps;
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
  if (insightsScopeMissing(account.scopes)) {
    // Sem a permissão de métricas, nada de `/insights`. O snapshot (`GET /{ig-user-id}`, só
    // `instagram_business_basic`) continua sendo chamado todo dia para conferir o token: o 190 —
    // inclusive o de token ausente ou com a cifra ilegível, antes do HTTP (METRICAS-088) — marca a
    // conta como em qualquer outra. Assim a conta sem a permissão (toda conta importada do
    // Laravel, até reconectar) não deixa de ter o token revogado detectado pela coleta. Nada é
    // gravado: sem os insights, a linha do dia seria só meia métrica.
    try {
      await insights.accountSnapshot(target);
    } catch (error) {
      return accountFailureOutcome(account, target, error, input.date, deps);
    }
    logInsightsPermissionMissing(deps, account, {
      dia: input.date,
      motivo: 'a conexão não concedeu a permissão de métricas',
      resultado: 'skipped',
    });
    return 'skipped';
  }

  let snapshot: Awaited<ReturnType<SocialInsights['accountSnapshot']>>;
  let daily: Awaited<ReturnType<SocialInsights['accountDailyInsights']>>;
  try {
    // Mesmo bloco, como no Laravel: falhou um, não grava nada (METRICAS-029).
    snapshot = await insights.accountSnapshot(target);
    daily = await insights.accountDailyInsights(target, input.date);
  } catch (error) {
    return accountFailureOutcome(account, target, error, input.date, deps);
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
 * reconectar (METRICAS-224, METRICAS-225). Também nada, sem chamar e com o aviso no log, quando
 * as permissões gravadas da conta não têm a de métricas (o despachante já as deixa de fora; o token
 * dessas contas é conferido pela coleta diária da conta) ou quando a conta já negou os insights
 * hoje com o mesmo token. Post que sai de "Publicado" ou é excluído durante a chamada não ganha a
 * linha (`gone`).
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
  if (insightsScopeMissing(account.scopes)) {
    logInsightsPermissionMissing(deps, account, {
      post_id: row.postId,
      motivo: 'a conexão não concedeu a permissão de métricas',
      resultado: 'skipped',
    });
    return 'skipped';
  }
  // A conta que negou os insights hoje (com este token) não é chamada de novo pelos outros posts
  // dela, como a conta expirada não era (METRICAS-224, METRICAS-300).
  const memory = await permissionMemoryToday(
    account,
    deps,
    'Memória da permissão de insights indisponível; coletando o post mesmo assim.',
  );
  if (memory === 'denied') {
    logInsightsPermissionMissing(deps, account, {
      post_id: row.postId,
      motivo: 'o Instagram já negou a permissão de métricas hoje (código 10)',
      resultado: 'skipped',
    });
    return 'skipped';
  }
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
    // O 10 vindo da mídia: a conta confirma se é da mídia ou da permissão (METRICAS-300); nunca
    // marca a conta. O 190 marca.
    const { outcome, accountPermission } = await mediaFailureOutcome(account, target, error, deps);
    if (outcome === 'unavailable') {
      logInsightsPermissionMissing(deps, account, {
        post_id: row.postId,
        motivo: 'o Instagram negou a permissão de métricas (código 10)',
        erro: error.message,
        resultado: outcome,
        permissao_da_conta: accountPermission,
      });
      return outcome;
    }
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
