import 'server-only';
import { getPool } from '@/server/db/client';
import { getRedis, whenRedisReady, withTimeout } from '@/server/jobs/queues';
import { ServiceUnavailableError } from '@/server/lib/errors';
import { HEALTH_CHECK_TIMEOUT_MS } from '@/server/lib/health';
import { logger } from '@/server/lib/logger';
import { restoreListState } from '@/server/modules/publishing/restore-list';
import { getStorage } from '@/server/storage';
import { toLaravelIso8601 } from '@/shared/rules/datetime';
import { isHeartbeatStale } from '@/shared/rules/system-health';
import { readHeartbeat } from './heartbeat';

/**
 * `/api/health` com a paridade do `HealthController` do Laravel (ARQUITETURA §29):
 *
 * - `database`: `select 1`;
 * - `storage_writable`: grava o arquivo fixo `health.txt` em `STORAGE_PATH` (gravação atômica:
 *   arquivo parcial + `rename`, então nada cresce e não sobra parcial) e confere que existe;
 * - `cron_heartbeat`: o batimento do worker com até 20 min (`detail` = o último em ISO 8601 ou
 *   "nunca executado");
 * - `redis`: `PING` (a fila e o agendador dependem dele; no Laravel não havia);
 * - `publishing`: a publicação não está suspensa pela lista do `cli posts:before-restore`
 *   (pendente ou ilegível: o banco voltou e o `posts:after-restore` não rodou; ARQUITETURA §32) —
 *   `detail` "suspensa"; no Laravel não havia. O monitor externo alerta, e a Saúde do sistema diz
 *   o comando.
 *
 * Cada checagem tem 1,5 s e rodam em paralelo (a resposta sai em ~1,5 s mesmo com tudo fora).
 * `detail` é curto e sem dado: "ok", o horário do batimento, o código do erro ou o nome dele
 * (o `class_basename` do Laravel). Nenhum dado de cliente.
 */

export interface HealthCheck {
  ok: boolean;
  detail: string;
}

export interface SystemHealthReport {
  status: 'ok' | 'degraded';
  checked_at: string;
  checks: {
    database: HealthCheck;
    storage_writable: HealthCheck;
    cron_heartbeat: HealthCheck;
    redis: HealthCheck;
    publishing: HealthCheck;
  };
}

/** Nome curto do erro, sem mensagem (que pode ter caminho, valor ou consulta). */
function errorDetail(error: unknown): string {
  if (error instanceof ServiceUnavailableError) {
    return 'TempoEsgotado';
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{2,20}$/.test(code)) {
    return code;
  }
  const name = error instanceof Error ? error.constructor.name || error.name : 'Erro';
  return name.slice(0, 40);
}

async function probe(name: string, check: () => Promise<HealthCheck>): Promise<HealthCheck> {
  try {
    return await withTimeout(check(), HEALTH_CHECK_TIMEOUT_MS);
  } catch (error) {
    logger.warn({ err: error, check: name }, 'Checagem de saúde falhou');
    return { ok: false, detail: errorDetail(error) };
  }
}

export async function checkSystemHealth(options: { now?: Date } = {}): Promise<SystemHealthReport> {
  const now = options.now ?? new Date();
  const [database, storageWritable, heartbeat, redis, publishing] = await Promise.all([
    probe('database', async () => {
      await getPool().query('select 1');
      return { ok: true, detail: 'ok' };
    }),
    probe('storage_writable', async () => {
      const storage = getStorage();
      await storage.write('health.txt', Buffer.from(toLaravelIso8601(now)));
      return (await storage.stat('health.txt')) !== null
        ? { ok: true, detail: 'ok' }
        : { ok: false, detail: 'ok' };
    }),
    probe('cron_heartbeat', async () => {
      const row = await readHeartbeat();
      if (row === null || row.lastRunAt === null) {
        return { ok: false, detail: 'nunca executado' };
      }
      return { ok: !isHeartbeatStale(row.lastRunAt, now), detail: toLaravelIso8601(row.lastRunAt) };
    }),
    probe('redis', async () => {
      const connection = getRedis();
      await whenRedisReady(connection, HEALTH_CHECK_TIMEOUT_MS);
      await connection.ping();
      return { ok: true, detail: 'ok' };
    }),
    probe('publishing', async () =>
      (await restoreListState()).kind === 'none'
        ? { ok: true, detail: 'ok' }
        : { ok: false, detail: 'suspensa' },
    ),
  ]);
  const checks = {
    database,
    storage_writable: storageWritable,
    cron_heartbeat: heartbeat,
    redis,
    publishing,
  };
  const healthy = Object.values(checks).every((check) => check.ok);
  return { status: healthy ? 'ok' : 'degraded', checked_at: toLaravelIso8601(now), checks };
}
