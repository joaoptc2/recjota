import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPool } from '@/server/db/client';
import { logger } from '@/server/lib/logger';
import { withTryAdvisoryLock } from '@/server/modules/publishing/step-lock';
import { runHeartbeat } from '@/server/modules/system/heartbeat';
import { captureLogger } from '../../helpers/log-capture';

/**
 * Queda da conexão do Postgres enquanto ela está **emprestada** do pool (revisão E3,
 * INFRA-WORKER-PG-ERRO-SEM-OUVINTE): o ouvinte de `error` do pool só cobre as conexões ociosas.
 * Sem um ouvinte na conexão emprestada, o `pg_terminate_backend` (reinício do Postgres, OOM,
 * failover) fazia o node-postgres emitir `error` sem ouvinte e o processo inteiro caía — no
 * worker, com todos os jobs em andamento. Aqui a queda é de verdade (`pg_terminate_backend` no
 * pid da conexão): sem o ouvinte, o vitest registra o `error` não tratado e o arquivo falha.
 */

async function backendPidWhere(condition: string): Promise<number | null> {
  const { rows } = await getPool().query<{ pid: number }>(
    `select pid from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and ${condition} limit 1`,
  );
  return rows[0]?.pid ?? null;
}

async function terminate(pid: number): Promise<void> {
  await getPool().query('select pg_terminate_backend($1)', [pid]);
}

describe('conexão do Postgres que cai enquanto está emprestada do pool', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a conexão emprestada que o Postgres derruba não derruba o processo: o erro vai para o log, a consulta seguinte rejeita, a conexão sai do pool e o pool segue atendendo', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const client = await getPool().connect();
    // O pool tira o próprio ouvinte ao emprestar; o da aplicação fica.
    expect(client.listenerCount('error')).toBeGreaterThan(0);
    const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
    const pid = rows[0]?.pid;
    expect(pid).toBeTypeOf('number');
    const ended = new Promise<void>((resolve) => client.once('end', () => resolve()));
    await terminate(pid as number);
    await ended;
    await expect(client.query('select 1')).rejects.toThrow();
    client.release();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'Conexão do Postgres perdida',
    );
    // A conexão morta não voltou para o pool: a próxima consulta funciona.
    const after = await getPool().query<{ one: number }>('select 1 as one');
    expect(after.rows[0]?.one).toBe(1);
  });

  it('trava de passo do motor (withTryAdvisoryLock): a sessão da trava cai no meio do passo → o passo recebe o aviso (signal), assertHeld() para o passo, o resultado é "trava perdida" e a conexão é descartada', async () => {
    const key = `zz-teste-queda:${Date.now()}`;
    let reachedAfterAssert = false;
    const result = await withTryAdvisoryLock(key, async (lock) => {
      expect(lock.signal.aborted).toBe(false);
      lock.assertHeld();
      const pid = await backendPidWhere(`query ilike '%pg_try_advisory_lock%'`);
      expect(pid).not.toBeNull();
      const aborted = new Promise<void>((resolve) =>
        lock.signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      await terminate(pid as number);
      await aborted;
      lock.assertHeld();
      reachedAfterAssert = true;
      return 'publicado';
    });
    expect(result).toEqual({ acquired: false, lost: true });
    expect(reachedAfterAssert).toBe(false);
    // A trava sumiu com a sessão: outro passo a pega. O Postgres solta a trava quando o processo
    // da sessão termina, um instante depois de a conexão cair (com a máquina ocupada, a primeira
    // tentativa ainda pode encontrá-la presa).
    await expect
      .poll(() => withTryAdvisoryLock(key, async () => 'segundo'), { timeout: 5_000, interval: 50 })
      .toEqual({ acquired: true, value: 'segundo' });
  });

  it('o passo que termina sem consultar a trava devolve o valor mesmo com a sessão perdida, e a conexão quebrada não volta ao pool', async () => {
    const key = `zz-teste-queda-fim:${Date.now()}`;
    const result = await withTryAdvisoryLock(key, async (lock) => {
      const pid = await backendPidWhere(`query ilike '%pg_try_advisory_lock%'`);
      const aborted = new Promise<void>((resolve) =>
        lock.signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      await terminate(pid as number);
      await aborted;
      return 'feito';
    });
    expect(result).toEqual({ acquired: true, value: 'feito' });
    const after = await getPool().query<{ one: number }>('select 1 as one');
    expect(after.rows[0]?.one).toBe(1);
  });

  it('batimento esperando a própria trava (pg_advisory_lock) com a sessão derrubada: runHeartbeat rejeita com o erro do banco e o processo continua de pé', async () => {
    const log = captureLogger();
    const holder = await getPool().connect();
    try {
      await holder.query('select pg_advisory_lock(hashtextextended($1, 0))', [
        'system-heartbeat:run:scheduler',
      ]);
      const running = runHeartbeat({
        now: new Date('2026-12-01T10:30:00.000Z'),
        logger: log.logger,
        lockWaitMs: 15_000,
      });
      const settled = running.then(
        () => 'resolveu',
        (error: unknown) => error,
      );
      await vi.waitFor(
        async () => {
          const pid = await backendPidWhere(
            `wait_event_type = 'Lock' and query ilike '%pg_advisory_lock%'`,
          );
          expect(pid).not.toBeNull();
          await terminate(pid as number);
        },
        { timeout: 5_000, interval: 50 },
      );
      const outcome = await settled;
      expect(outcome).toBeInstanceOf(Error);
      expect(String((outcome as Error).message)).toMatch(/terminat/i);
    } finally {
      await holder.query('select pg_advisory_unlock_all()');
      holder.release();
    }
    const after = await getPool().query<{ one: number }>('select 1 as one');
    expect(after.rows[0]?.one).toBe(1);
  });
});
