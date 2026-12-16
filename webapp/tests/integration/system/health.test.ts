import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as liveHealth } from '@/app/api/health/live/route';
import { GET as fullHealth } from '@/app/api/health/route';
import { closeDb, getDb } from '@/server/db/client';
import { systemHeartbeats } from '@/server/db/schema';
import { closeQueues } from '@/server/jobs/queues';
import { resetEnvCache } from '@/server/lib/env';
import { checkSystemHealth } from '@/server/modules/system/health';
import { getStorage } from '@/server/storage';
import { HEARTBEAT_NAME } from '@/shared/rules/system-health';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient } from '../../helpers/factories';

// `connection()` só existe dentro de uma requisição do Next.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  connection: async () => undefined,
}));

/**
 * `/api/health` (paridade com o `HealthController` e o `HealthEndpointTest` do Laravel) e a
 * verificação de vida do Docker em `/api/health/live` (ARQUITETURA §12 e §29).
 */

let storageRoot: string;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  storageRoot = await mkdtemp(path.join(tmpdir(), 'recjota-health-'));
  vi.stubEnv('STORAGE_PATH', storageRoot);
  resetEnvCache();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetEnvCache();
  await rm(storageRoot, { recursive: true, force: true });
});

async function beat(at: Date) {
  await getDb()
    .insert(systemHeartbeats)
    .values({ name: HEARTBEAT_NAME, lastRunAt: at, lastStatus: 'ok' })
    .onConflictDoUpdate({ target: systemHeartbeats.name, set: { lastRunAt: at } });
}

describe('/api/health (saúde completa)', () => {
  it('tudo em ordem com batimento recente: 200, "ok", checked_at e as cinco checagens; nada de dado de cliente (CLIENTES-075, CLIENTES-132, CLIENTES-238)', async () => {
    await createClient({ name: 'Cliente Secreto Ltda' });
    await beat(new Date(Date.now() - 5 * 60_000));
    const response = await fullHealth();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json();
    expect(body.status).toBe('ok');
    expect(body.checked_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00$/);
    expect(Object.keys(body.checks).sort()).toEqual([
      'cron_heartbeat',
      'database',
      'publishing',
      'redis',
      'storage_writable',
    ]);
    expect(body.checks.database).toEqual({ ok: true, detail: 'ok' });
    expect(body.checks.publishing).toEqual({ ok: true, detail: 'ok' });
    expect(body.checks.storage_writable).toEqual({ ok: true, detail: 'ok' });
    expect(body.checks.redis).toEqual({ ok: true, detail: 'ok' });
    expect(body.checks.cron_heartbeat.ok).toBe(true);
    expect(JSON.stringify(body)).not.toContain('Cliente Secreto');
  });

  it('publicação suspensa pela lista do posts:before-restore (pendente ou ilegível): 503 "degraded" com publishing "suspensa", sem o ponto nem o caminho; aplicada, volta a 200 (ARQUITETURA §32)', async () => {
    await beat(new Date());
    const file = path.join(storageRoot, 'manutencao', 'lista-restauracao.json');
    await mkdir(path.dirname(file), { recursive: true });
    const list = {
      format: 1,
      point: '2026-12-05T08:30:00.000Z',
      pointLabel: '2026-12-05 08:30 UTC',
      desde: 'recjota-20261205-083000.sql.gz',
      createdAt: '2026-12-05T10:00:00.000Z',
      published: [],
      changed: [],
      appliedAt: null,
    };
    await writeFile(file, JSON.stringify(list));
    const pending = await fullHealth();
    expect(pending.status).toBe(503);
    const body = await pending.json();
    expect(body.status).toBe('degraded');
    expect(body.checks.publishing).toEqual({ ok: false, detail: 'suspensa' });
    expect(JSON.stringify(body)).not.toContain('2026-12-05');
    expect(JSON.stringify(body)).not.toContain('manutencao');
    await writeFile(file, '{"format": 1, "danificada": ');
    expect((await checkSystemHealth()).checks.publishing).toEqual({
      ok: false,
      detail: 'suspensa',
    });
    await writeFile(file, JSON.stringify({ ...list, appliedAt: '2026-12-05T11:00:00.000Z' }));
    const applied = await fullHealth();
    expect(applied.status).toBe(200);
    expect((await applied.json()).checks.publishing).toEqual({ ok: true, detail: 'ok' });
  });

  it('batimento velho (mais de 20 min) ou que nunca rodou: 503 "degraded" com o detalhe do batimento (CLIENTES-077, CLIENTES-237, CLIENTES-239)', async () => {
    const now = new Date('2026-12-11T12:00:00Z');
    expect((await checkSystemHealth({ now })).checks.cron_heartbeat).toEqual({
      ok: false,
      detail: 'nunca executado',
    });
    await beat(new Date('2026-12-11T11:39:00Z'));
    const stale = await checkSystemHealth({ now });
    expect(stale.status).toBe('degraded');
    expect(stale.checks.cron_heartbeat).toEqual({ ok: false, detail: '2026-12-11T11:39:00+00:00' });
    expect(stale.checked_at).toBe('2026-12-11T12:00:00+00:00');
    // 20 min exatos ainda é saudável (o `lessThan` do Laravel).
    await beat(new Date('2026-12-11T11:40:00Z'));
    expect((await checkSystemHealth({ now })).checks.cron_heartbeat.ok).toBe(true);

    await beat(new Date(Date.now() - 45 * 60_000));
    const response = await fullHealth();
    expect(response.status).toBe(503);
    expect((await response.json()).status).toBe('degraded');
  });

  it('disco sem escrita (STORAGE_PATH é um arquivo): storage_writable falso com o código curto, sem caminho nem mensagem (CLIENTES-076)', async () => {
    await beat(new Date());
    const file = path.join(storageRoot, 'nao-e-pasta');
    await writeFile(file, 'x');
    vi.stubEnv('STORAGE_PATH', file);
    resetEnvCache();
    const report = await checkSystemHealth();
    expect(report.status).toBe('degraded');
    expect(report.checks.storage_writable.ok).toBe(false);
    expect(report.checks.storage_writable.detail).toMatch(/^[A-Z0-9_]{2,20}$/);
    expect(JSON.stringify(report)).not.toContain(storageRoot);
  });

  it('checagem que devolve falso sem lançar sai como {ok: false, detail: "ok"}, como no Laravel (CLIENTES-208)', async () => {
    await beat(new Date());
    vi.spyOn(getStorage(), 'stat').mockResolvedValue(null);
    const report = await checkSystemHealth();
    expect(report.checks.storage_writable).toEqual({ ok: false, detail: 'ok' });
    expect(report.status).toBe('degraded');
  });

  it('o teste de escrita usa sempre o mesmo arquivo, gravado de forma atômica: chamadas repetidas e simultâneas não deixam parcial nem arquivos novos (CLIENTES-207)', async () => {
    await beat(new Date());
    const reports = await Promise.all(Array.from({ length: 8 }, () => checkSystemHealth()));
    expect(reports.every((report) => report.checks.storage_writable.ok)).toBe(true);
    await checkSystemHealth();
    expect(await readdir(storageRoot)).toEqual(['health.txt']);
    expect(await readFile(path.join(storageRoot, 'health.txt'), 'utf8')).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00$/,
    );
  });
});

describe('/api/health com um serviço fora: responde no prazo, 503 e detalhe curto (nunca pendura)', () => {
  afterEach(async () => {
    await closeQueues();
    await closeDb();
  });

  async function timedHealth() {
    const start = Date.now();
    const response = await fullHealth();
    return { response, elapsed: Date.now() - start, body: await response.json() };
  }

  it('sem batimento nenhum (instalação nova): 503 "degraded" com o banco respondendo e cron_heartbeat "nunca executado" (CLIENTES-237)', async () => {
    const { response, body } = await timedHealth();
    expect(response.status).toBe(503);
    expect(body.status).toBe('degraded');
    expect(body.checks.database).toEqual({ ok: true, detail: 'ok' });
    expect(body.checks.cron_heartbeat).toEqual({ ok: false, detail: 'nunca executado' });
    expect(body.checks.redis).toEqual({ ok: true, detail: 'ok' });
  });

  it('Redis fora do ar (porta fechada): 503 em menos de 3 s, redis com o detalhe curto e o resto respondendo', async () => {
    await beat(new Date());
    await closeQueues();
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1');
    resetEnvCache();
    const { response, elapsed, body } = await timedHealth();
    expect(elapsed).toBeLessThan(3_000);
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(body.status).toBe('degraded');
    expect(body.checks.redis.ok).toBe(false);
    expect(body.checks.redis.detail).toMatch(/^[A-Za-z0-9_]{2,40}$/);
    expect(body.checks.database).toEqual({ ok: true, detail: 'ok' });
    expect(body.checks.cron_heartbeat.ok).toBe(true);
    expect(JSON.stringify(body)).not.toContain('127.0.0.1');
  });

  it('banco fora do ar (porta fechada): 503 em menos de 3 s, database e cron_heartbeat com o código curto, sem endereço nem mensagem', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://postgres@127.0.0.1:1/nao_existe');
    resetEnvCache();
    await closeDb();
    const { response, elapsed, body } = await timedHealth();
    expect(elapsed).toBeLessThan(3_000);
    expect(response.status).toBe(503);
    expect(body.status).toBe('degraded');
    expect(body.checks.database.ok).toBe(false);
    expect(body.checks.database.detail).toMatch(/^[A-Za-z0-9_]{2,40}$/);
    expect(body.checks.cron_heartbeat.ok).toBe(false);
    expect(body.checks.redis).toEqual({ ok: true, detail: 'ok' });
    expect(body.checks.storage_writable).toEqual({ ok: true, detail: 'ok' });
    expect(JSON.stringify(body)).not.toContain('127.0.0.1');
    expect(JSON.stringify(body)).not.toContain('nao_existe');
  });
});

describe('/api/health/live (verificação de vida do Docker)', () => {
  it('continua 200 com o worker parado (batimento velho ou ausente) e o disco sem escrita: o web não fica "unhealthy" nem reinicia em laço (CLIENTES-078)', async () => {
    const file = path.join(storageRoot, 'nao-e-pasta');
    await writeFile(file, 'x');
    vi.stubEnv('STORAGE_PATH', file);
    resetEnvCache();
    const withoutBeat = await liveHealth();
    expect(withoutBeat.status).toBe(200);
    expect(await withoutBeat.json()).toEqual({ status: 'ok' });

    await beat(new Date(Date.now() - 3 * 3600_000));
    const stale = await liveHealth();
    expect(stale.status).toBe(200);
    expect(stale.headers.get('cache-control')).toBe('no-store');
    expect((await fullHealth()).status).toBe(503);
  });
});
