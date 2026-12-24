import 'server-only';
import { and, asc, eq, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb, getPool, withTransaction } from '@/server/db/client';
import { clients, socialAccounts, systemHeartbeats } from '@/server/db/schema';
import { getRedis, whenRedisReady, withTimeout } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { ServiceUnavailableError } from '@/server/lib/errors';
import { instagramEnabled } from '@/server/lib/features';
import type { Logger } from '@/server/lib/logger';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import {
  deliverSystemAlert,
  diskSpaceAlert,
  expiringTokensAlert,
  failedJobsAlert,
  SYSTEM_ALERT_COOLDOWN_HOURS,
  type SystemAlertKind,
  type SystemAlertText,
  workerStoppedAlert,
} from '@/server/modules/notifications/system';
import { ConnectionStatus } from '@/shared/enums';
import { toLaravelIso8601 } from '@/shared/rules/datetime';
import { accountHandle } from '@/shared/rules/posts';
import {
  DISK_ALERT_PERCENT,
  type DiskUsage,
  diskUsedPercent,
  HEARTBEAT_NAME,
  isHeartbeatStale,
  TOKEN_ALERT_DAYS,
} from '@/shared/rules/system-health';
import { readStorageDisk } from './disk';
import {
  advanceFailedWindow,
  countFailedJobsBetween,
  type FailedCounts,
  QUEUE_READ_TIMEOUT_MS,
  readFailedWindowEnd,
} from './failed-jobs';

/**
 * Batimento do worker (`system:healthcheck` do Laravel; agendador `batimento`, a cada 5 min;
 * ARQUITETURA §29). Cada execução grava a linha `scheduler` de `system_heartbeats` e avisa os
 * owners (`notifySystemAlert`, no máximo uma vez a cada 12 h por tipo) quando:
 *
 * - o batimento **anterior** estava parado (mais de 20 min): `workerStoppedAlert`, só quando
 *   existia linha (a primeiríssima execução não avisa, CLIENTES-051). O aviso sai quando o worker
 *   **volta**: o e-mail passa pela fila `mail`, que é o próprio worker. Enquanto ele está parado,
 *   só a tela de Configurações e o `/api/health` (503) denunciam (CLIENTES-273). Se o aviso não
 *   sai (o banco recusa), o intervalo fica guardado no Redis e o batimento seguinte tenta de novo
 *   (o anterior dele já é recente);
 * - jobs falharam desde a última contagem que deu certo, em todas as filas, pelo instante da
 *   falha, e, à parte, e-mails com link secreto que não saíram (`failedJobsAlert`, com o texto de
 *   cada parte; sem contagem nem batimento anterior, conta todos, CLIENTES-198);
 * - há contas do Instagram conectadas com o token vencendo em até 3 dias, vencidas inclusive
 *   (`expiringTokensAlert`, o `connected()->expiringWithin(3)` do Laravel).
 *
 * Duas execuções ao mesmo tempo (reinício do worker, duas réplicas) se enfileiram numa trava de
 * transação (`pg_advisory_xact_lock`) só para ler o anterior e gravar o novo: a segunda vê o
 * batimento da primeira como anterior (recente, sem alerta), e o batimento nunca anda para trás.
 * A janela de jobs falhados é guardada à parte (`advanceFailedWindow`, `ZADD GT`) e só avança
 * depois de contar e avisar. A trava de 12 h no Redis cobre o resto; alerta que não sai solta a
 * trava dele (`deliverSystemAlert`). Roda na fila própria `system` (nunca atrás da `default`) e
 * uma vez quando o worker sobe. Divergência (CLIENTES-201): `last_duration_ms` é a duração da
 * execução inteira e `last_status`/`last_message` dizem quando uma conferência falhou (no
 * Laravel, sempre ≈ 0, `ok` e nulo).
 */

export interface HeartbeatRow {
  lastRunAt: Date | null;
  lastDurationMs: number | null;
  lastStatus: string;
  lastMessage: string | null;
}

const heartbeatColumns = {
  lastRunAt: systemHeartbeats.lastRunAt,
  lastDurationMs: systemHeartbeats.lastDurationMs,
  lastStatus: systemHeartbeats.lastStatus,
  lastMessage: systemHeartbeats.lastMessage,
};

/** A linha do batimento (`scheduler`), ou `null` se o worker nunca bateu. */
export async function readHeartbeat(db: DbOrTx = getDb()): Promise<HeartbeatRow | null> {
  const [row] = await db
    .select(heartbeatColumns)
    .from(systemHeartbeats)
    .where(eq(systemHeartbeats.name, HEARTBEAT_NAME))
    .limit(1);
  return row ?? null;
}

export interface ExpiringAccount {
  ulid: string;
  handle: string;
  clientName: string | null;
  /**
   * ULID do cliente da conta, também do arquivado (que sai sem nome): o alerta leva os ULIDs dos
   * clientes que cita, pelo nome ou pelo @ da conta (LGPD, ARQUITETURA §30). Nulo sem cliente.
   */
  clientUlid: string | null;
  tokenExpiresAt: Date;
}

/**
 * Contas do Instagram `connected`, não removidas, com o token vencendo até `now + days` (sem
 * limite inferior: vencida e ainda `connected` entra, CLIENTES-183), do vencimento mais próximo
 * ao mais distante. Cliente arquivado (soft delete) sai como nome nulo (a relação nula do
 * Laravel). Lê só o banco, nunca a Graph API (CLIENTES-176).
 */
export async function connectedAccountsExpiringWithin(
  ctx: RequestContext,
  days: number,
  now: Date,
  db: DbOrTx = getDb(),
): Promise<ExpiringAccount[]> {
  const limit = new Date(now.getTime() + days * 86_400_000);
  const rows = await db
    .select({
      ulid: socialAccounts.ulid,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
      tokenExpiresAt: socialAccounts.tokenExpiresAt,
      clientName: clients.name,
      // Também o do arquivado (o `leftJoin` acima o deixa de fora, como o nome).
      clientUlid: sql<
        string | null
      >`(select ${clients.ulid} from ${clients} where ${clients.id} = ${socialAccounts.clientId})`,
    })
    .from(socialAccounts)
    .leftJoin(clients, and(eq(clients.id, socialAccounts.clientId), isNull(clients.deletedAt)))
    .where(
      and(
        tenantScope(ctx, socialAccounts.clientId),
        eq(socialAccounts.connectionStatus, ConnectionStatus.Connected),
        isNull(socialAccounts.deletedAt),
        isNotNull(socialAccounts.tokenExpiresAt),
        lte(socialAccounts.tokenExpiresAt, limit),
      ),
    )
    .orderBy(asc(socialAccounts.tokenExpiresAt), asc(socialAccounts.id));
  return rows.map((row) => ({
    ulid: row.ulid,
    handle: accountHandle(row),
    clientName: row.clientName,
    clientUlid: row.clientUlid,
    tokenExpiresAt: row.tokenExpiresAt as Date,
  }));
}

/**
 * Grava o batimento de `now` e devolve o anterior, sob a trava do batimento: duas execuções ao
 * mesmo tempo gravam uma depois da outra, e a segunda lê a primeira como anterior. O batimento
 * nunca anda para trás: se a outra execução gravou um instante mais novo (ela pegou a trava
 * antes, mas começou depois), esta não sobrescreve a linha (`setWhere`).
 */
async function recordBeat(now: Date, durationMs: number): Promise<HeartbeatRow | null> {
  return withTransaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`system-heartbeat:${HEARTBEAT_NAME}`}, 0))`,
    );
    const previous = await readHeartbeat(tx);
    const values = {
      lastRunAt: now,
      lastDurationMs: durationMs,
      lastStatus: 'ok',
      lastMessage: null,
    };
    await tx
      .insert(systemHeartbeats)
      .values({ name: HEARTBEAT_NAME, ...values })
      .onConflictDoUpdate({
        target: systemHeartbeats.name,
        set: values,
        setWhere: sql`${systemHeartbeats.lastRunAt} is null or ${systemHeartbeats.lastRunAt} <= excluded.last_run_at`,
      });
    return previous;
  });
}

/** Motivo curto e sem dado (código ou nome do erro), para o log e o `last_message`. */
function shortReason(error: unknown): string {
  if (error instanceof ServiceUnavailableError) {
    return 'Redis indisponível';
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code)) {
    return code;
  }
  const name = error instanceof Error ? error.constructor.name || error.name : 'erro';
  return name.slice(0, 40);
}

export type AlertOutcome = 'sent' | 'cooldown' | 'no_owner' | 'stale' | 'failed';

export interface HeartbeatOutcome {
  /** O batimento anterior em ISO 8601, `null` sem anterior (ou sem data). */
  previousRunAt: string | null;
  /** O anterior existia e estava parado (o alerta de worker parado foi tentado). */
  workerWasStopped: boolean;
  /** Jobs das filas que falharam desde a última contagem; `null` se a fila não respondeu. */
  failedJobs: number | null;
  /** E-mails com link secreto que não saíram no mesmo intervalo; `null` se a fila não respondeu. */
  failedLinkMails: number | null;
  /** Contas conectadas com o token vencendo em até 3 dias; `null` se a consulta falhou. */
  expiringTokens: number | null;
  /** Porcentagem usada do volume do `STORAGE_PATH`; `null` se o `statfs` falhou (Fase 2). */
  diskUsedPercent: number | null;
  alerts: Partial<Record<SystemAlertKind, AlertOutcome>>;
  status: 'ok' | 'erro';
  /** Outro batimento estava em andamento além da espera: este não gravou nem contou nada. */
  skipped?: true;
  /** As linhas do comando do Laravel (sem segredo), para o log e o resultado do job. */
  lines: string[];
}

export interface HeartbeatDeps {
  now?: Date;
  logger: Logger;
  /** Espera máxima pela trava do batimento (padrão `HEARTBEAT_RUN_LOCK_WAIT_MS`; testes encurtam). */
  lockWaitMs?: number;
  /** Leitura do disco do `STORAGE_PATH` (padrão `readStorageDisk`; testes injetam o uso). */
  readDisk?: () => Promise<DiskUsage | null>;
}

/**
 * Aviso de worker parado que não saiu (o banco recusou a gravação): o intervalo fica guardado
 * para o batimento seguinte tentar de novo — o anterior dele já é recente e não avisaria. Uma
 * chave só (`SET NX`: fica o intervalo mais antigo), apagada quando o aviso sai, cai na trava de
 * 12 h ou não tem owner; some sozinha em 15 dias.
 */
const PENDING_STOPPED_TTL_SECONDS = 15 * 86_400;

export function pendingStoppedAlertKey(): string {
  return `${getEnv().REDIS_PREFIX}:system-heartbeat:stopped-pending`;
}

interface StoppedInterval {
  since: Date | null;
  until: Date;
}

async function pendingStoppedCommand<T>(run: (redis: ReturnType<typeof getRedis>) => Promise<T>) {
  const deadline = Date.now() + QUEUE_READ_TIMEOUT_MS;
  const redis = getRedis();
  await whenRedisReady(redis, QUEUE_READ_TIMEOUT_MS);
  return withTimeout(run(redis), Math.max(1, deadline - Date.now()));
}

async function readPendingStopped(): Promise<StoppedInterval | null> {
  const raw = await pendingStoppedCommand((redis) => redis.get(pendingStoppedAlertKey()));
  if (raw === null) {
    return null;
  }
  const parsed = JSON.parse(raw) as { since?: unknown; until?: unknown };
  const until = typeof parsed.until === 'number' ? new Date(parsed.until) : null;
  if (until === null || Number.isNaN(until.getTime())) {
    return null;
  }
  const since = typeof parsed.since === 'number' ? new Date(parsed.since) : null;
  return { since: since !== null && !Number.isNaN(since.getTime()) ? since : null, until };
}

async function savePendingStopped(interval: StoppedInterval): Promise<void> {
  const value = JSON.stringify({
    since: interval.since?.getTime() ?? null,
    until: interval.until.getTime(),
  });
  await pendingStoppedCommand((redis) =>
    redis.set(pendingStoppedAlertKey(), value, 'EX', PENDING_STOPPED_TTL_SECONDS, 'NX'),
  );
}

async function clearPendingStopped(): Promise<void> {
  await pendingStoppedCommand((redis) => redis.del(pendingStoppedAlertKey()));
}

/** Chave da trava de sessão que serializa o batimento inteiro (outra que a do `recordBeat`). */
const RUN_LOCK_KEY = `system-heartbeat:run:${HEARTBEAT_NAME}`;

/**
 * Quanto um batimento espera o outro, em andamento, terminar (`lock_timeout` da conexão da
 * trava). Cobre o pior caso de uma execução normal (cada conferência tem prazo de ~1,5 s; os
 * alertas são transações curtas); passou disso, a outra está presa e esta sai sem contar.
 */
export const HEARTBEAT_RUN_LOCK_WAIT_MS = 45_000;

/** Resultado de quem não pegou a trava: nada contado, nada avançado, nada gravado. */
function skippedOutcome(): HeartbeatOutcome {
  return {
    previousRunAt: null,
    workerWasStopped: false,
    failedJobs: null,
    failedLinkMails: null,
    expiringTokens: null,
    diskUsedPercent: null,
    alerts: {},
    status: 'ok',
    skipped: true,
    lines: ['Outro batimento ainda está em andamento; este não contou nada.'],
  };
}

/**
 * Batimento do worker, **serializado por inteiro**: uma trava de sessão do Postgres
 * (`pg_advisory_lock`, numa conexão só dela, solta no `finally` e, se o processo morrer, junto
 * com a conexão) envolve gravar o batimento, contar, avisar e avançar a janela. Sem ela, um
 * batimento que começava enquanto outro ainda gravava o alerta encontrava a trava de 12 h
 * ocupada, registrava "já enviado" e avançava a janela dos falhados; se a transação do primeiro
 * falhava depois, ele soltava a trava de 12 h, mas a janela já tinha passado da falha e o owner
 * nunca era avisado (§29). Quem chega com outro em andamento espera até
 * `HEARTBEAT_RUN_LOCK_WAIT_MS` e então roda vendo o resultado do primeiro (como antes, a
 * segunda execução vê a primeira como anterior); se a espera estoura, sai sem contar nem
 * avançar a janela e deixa uma linha curta no log.
 */
export async function runHeartbeat(deps: HeartbeatDeps): Promise<HeartbeatOutcome> {
  const client = await getPool().connect();
  let locked = false;
  try {
    try {
      const waitMs = Math.max(1, Math.trunc(deps.lockWaitMs ?? HEARTBEAT_RUN_LOCK_WAIT_MS));
      await client.query(`set lock_timeout = ${waitMs}`);
      await client.query('select pg_advisory_lock(hashtextextended($1, 0))', [RUN_LOCK_KEY]);
      locked = true;
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== '55P03') {
        throw error;
      }
      deps.logger.warn('Batimento ignorado: outro batimento ainda está em andamento.');
      return skippedOutcome();
    } finally {
      await client.query('reset lock_timeout').catch(() => undefined);
    }
    return await runHeartbeatLocked(deps);
  } finally {
    // Se a trava não sai (a consulta do unlock falhou com a conexão viva), a conexão é
    // descartada em vez de voltar ao pool: o Postgres solta a trava de sessão quando ela fecha.
    // Devolvida ao pool, ela seguraria a trava e os batimentos seguintes, em outra conexão,
    // esperariam o prazo inteiro e sairiam "ignorados" até ela ser reciclada.
    let discard = false;
    if (locked) {
      await client
        .query('select pg_advisory_unlock(hashtextextended($1, 0))', [RUN_LOCK_KEY])
        .catch((error: unknown) => {
          discard = true;
          deps.logger.warn(
            { err: error },
            'Batimento: não foi possível soltar a trava (a conexão é descartada)',
          );
        });
    }
    client.release(discard);
  }
}

async function runHeartbeatLocked(deps: HeartbeatDeps): Promise<HeartbeatOutcome> {
  const started = Date.now();
  const now = deps.now ?? new Date();
  const log = deps.logger;
  const previous = await recordBeat(now, Date.now() - started);

  const lines: string[] = [];
  const problems: string[] = [];
  const alerts: HeartbeatOutcome['alerts'] = {};

  const send = async (alert: SystemAlertText): Promise<AlertOutcome> => {
    const outbox = new MailOutbox();
    try {
      // Transação própria; se ela não comita, a trava de 12 h que pegou é solta.
      const result = await deliverSystemAlert(outbox, alert, now);
      if (!result.sent) {
        alerts[alert.kind] = result.reason;
        lines.push(
          result.reason === 'cooldown'
            ? `Alerta "${alert.kind}" já enviado nas últimas ${SYSTEM_ALERT_COOLDOWN_HOURS}h; não repetido.`
            : result.reason === 'stale'
              ? `Alerta "${alert.kind}" não enviado: um cliente citado foi excluído de vez no meio; o próximo batimento avisa.`
              : 'Nenhum owner ativo para receber o alerta.',
        );
        return result.reason;
      }
      const flushed = await outbox.flush();
      alerts[alert.kind] = 'sent';
      if (flushed.mails.failed > 0) {
        // A linha em `notifications` ficou; o e-mail não entrou na fila (Redis fora no meio).
        problems.push(`e-mail do alerta ${alert.kind}: fila indisponível`);
      }
      return 'sent';
    } catch (error) {
      alerts[alert.kind] = 'failed';
      problems.push(`alerta ${alert.kind}: ${shortReason(error)}`);
      log.error({ err: error, alerta: alert.kind }, 'Batimento: o alerta do sistema não saiu');
      return 'failed';
    }
  };

  // Worker parado: o anterior desta execução, senão um aviso que não saiu num batimento antes.
  const workerWasStopped = previous !== null && isHeartbeatStale(previous.lastRunAt, now);
  let stopped: StoppedInterval | null = null;
  if (workerWasStopped) {
    const since = previous.lastRunAt === null ? 'sempre' : toLaravelIso8601(previous.lastRunAt);
    lines.push(`Agendador havia parado desde ${since}.`);
    stopped = { since: previous.lastRunAt, until: now };
  } else {
    try {
      stopped = await readPendingStopped();
    } catch (error) {
      log.warn({ err: error }, 'Batimento: não foi possível ler o aviso de worker parado pendente');
    }
    if (stopped !== null) {
      const since = stopped.since === null ? 'sempre' : toLaravelIso8601(stopped.since);
      lines.push(`Aviso pendente: o agendador havia parado desde ${since}.`);
    }
  }
  if (stopped !== null) {
    const outcome = await send(workerStoppedAlert(stopped.since, stopped.until));
    try {
      if (outcome === 'failed') {
        await savePendingStopped(stopped);
      } else {
        await clearPendingStopped();
      }
    } catch (error) {
      log.warn({ err: error }, 'Batimento: não foi possível guardar o aviso de worker parado');
    }
  }

  // Jobs falhados: a janela começa no fim da última contagem que deu certo (guardada no Redis,
  // separada do batimento), senão no batimento anterior, senão no começo. Contagem que falha
  // (Redis lento) ou alerta que não sai não avança a janela: o próximo batimento conta de novo.
  // Na primeira contagem (sem janela guardada), o começo desta é guardado (`ZADD NX`), senão a
  // seguinte começaria neste batimento e perderia o intervalo.
  let counts: FailedCounts | null = null;
  let windowStart: Date | null | undefined;
  const keepWindowStart = async (): Promise<void> => {
    if (windowStart === undefined) {
      return;
    }
    await advanceFailedWindow(windowStart ?? new Date(0), { onlyIfMissing: true }).catch(
      (error: unknown) =>
        log.warn({ err: error }, 'Batimento: não foi possível guardar o começo da janela'),
    );
  };
  try {
    const counted = await readFailedWindowEnd();
    windowStart = counted ?? previous?.lastRunAt ?? null;
    // Outra execução, com um agora mais novo, já contou até depois deste batimento.
    counts =
      windowStart !== null && windowStart.getTime() >= now.getTime()
        ? { jobs: 0, linkMails: 0 }
        : await countFailedJobsBetween(windowStart, now);
  } catch (error) {
    problems.push(`jobs falhados: ${shortReason(error)}`);
    log.warn({ err: error }, 'Batimento: não foi possível contar os jobs falhados');
    await keepWindowStart();
  }
  if (counts !== null && counts.jobs > 0) {
    lines.push(`${counts.jobs} job(s) falharam desde o último batimento.`);
  }
  if (counts !== null && counts.linkMails > 0) {
    lines.push(`${counts.linkMails} e-mail(s) com link não saíram desde o último batimento.`);
  }
  if (counts !== null) {
    const outcome =
      counts.jobs + counts.linkMails > 0
        ? await send(failedJobsAlert(counts.jobs, counts.linkMails))
        : null;
    if (outcome === 'failed') {
      await keepWindowStart();
    } else {
      try {
        await advanceFailedWindow(now);
      } catch (error) {
        // Sem avançar, o próximo batimento conta a mesma janela de novo (a trava de 12 h segura
        // o e-mail repetido).
        log.warn({ err: error }, 'Batimento: não foi possível guardar o fim da janela de falhados');
      }
    }
  }

  let expiringTokens: number | null = null;
  // Sem a publicação automática (INSTAGRAM_ENABLED desligada) ninguém renova os tokens do
  // Instagram, e o aviso de "tokens vencendo" seria um alarme falso a cada 12 h (ARQUITETURA §34).
  if (instagramEnabled()) {
    try {
      // Todas as contas de todos os clientes: contexto de sistema explícito (CLIENTES-174).
      const accounts = await connectedAccountsExpiringWithin(
        systemContext(),
        TOKEN_ALERT_DAYS,
        now,
      );
      expiringTokens = accounts.length;
      if (accounts.length > 0) {
        lines.push(`${accounts.length} token(s) vencem em menos de ${TOKEN_ALERT_DAYS} dias.`);
        await send(
          expiringTokensAlert(
            accounts.map((account) => ({
              handle: account.handle,
              clientName: account.clientName,
              clientUlid: account.clientUlid,
            })),
          ),
        );
      }
    } catch (error) {
      problems.push(`tokens: ${shortReason(error)}`);
      log.warn({ err: error }, 'Batimento: não foi possível conferir os tokens que vencem');
    }
  }

  // Espaço em disco (Fase 2, ESPEC A.17): a partir de 90% usado, o alerta `espaco_em_disco` (com
  // a trava de 12 h). Leitura que falha não conta como problema do batimento: a Saúde mostra
  // "indisponível" e o próximo batimento tenta de novo.
  let diskPercent: number | null = null;
  const usage = await (deps.readDisk ?? readStorageDisk)().catch((error: unknown) => {
    log.warn({ err: error }, 'Batimento: não foi possível ler o espaço em disco');
    return null;
  });
  if (usage !== null) {
    diskPercent = diskUsedPercent(usage);
    if (diskPercent >= DISK_ALERT_PERCENT) {
      lines.push(`Disco dos arquivos ${diskPercent}% cheio.`);
      await send(diskSpaceAlert(usage, diskPercent));
    }
  }

  const status = problems.length > 0 ? 'erro' : 'ok';
  await getDb()
    .update(systemHeartbeats)
    .set({
      lastDurationMs: Date.now() - started,
      lastStatus: status,
      lastMessage:
        problems.length > 0
          ? `Conferência incompleta: ${problems.join('; ')}.`.slice(0, 500)
          : null,
    })
    .where(and(eq(systemHeartbeats.name, HEARTBEAT_NAME), eq(systemHeartbeats.lastRunAt, now)));

  lines.push(`Batimento registrado em ${toLaravelIso8601(now)} (UTC).`);
  log.info(
    {
      linhas: lines,
      anterior: previous?.lastRunAt ? toLaravelIso8601(previous.lastRunAt) : null,
      jobs_falhados: counts?.jobs ?? null,
      emails_com_link_falhos: counts?.linkMails ?? null,
      tokens_vencendo: expiringTokens,
      disco_usado: diskPercent,
      alertas: alerts,
      status,
    },
    'Batimento registrado',
  );
  return {
    previousRunAt: previous?.lastRunAt ? toLaravelIso8601(previous.lastRunAt) : null,
    workerWasStopped,
    failedJobs: counts?.jobs ?? null,
    failedLinkMails: counts?.linkMails ?? null,
    expiringTokens,
    diskUsedPercent: diskPercent,
    alerts,
    status,
    lines,
  };
}
