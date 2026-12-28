import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { getPool } from '@/server/db/client';
import { QueueName, WORKER_RECONNECT_MAX_DELAY_MS } from '@/server/jobs/queues';
import { startWorker } from '@/worker/main';
import {
  jobState,
  sleep,
  startMailWorker,
  timed,
  useRedisProxy,
} from '../../helpers/worker-shutdown';

/**
 * Encerramento do worker (SIGTERM) com o Redis caindo, voltando ou travando
 * (proxy TCP entre o worker e o Redis de teste). O processador de um job não
 * usa a conexão do Worker (chama API, grava no banco): ele nunca pode ser
 * abandonado no meio por causa do Redis, só pelo prazo do encerramento. As
 * quedas longas, que dependem do lock do job, ficam em worker-job-lock.test.ts.
 */

/** Avisos do log do worker (`component: 'worker'`), para conferir o que ele diz. */
const workerLog = vi.hoisted(() => ({ warn: undefined as MockInstance | undefined }));

vi.mock('@/server/lib/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/lib/logger')>();
  return {
    ...actual,
    createLogger(bindings: Record<string, unknown>) {
      const child = actual.createLogger(bindings);
      if (bindings.component === 'worker') {
        workerLog.warn = vi.spyOn(child, 'warn');
      }
      return child;
    },
  };
});

/** Avisos do worker sobre o fechamento do banco: `[campos, mensagem]`. */
function dbCloseWarnings(): [Record<string, unknown>, string][] {
  const calls = (workerLog.warn?.mock.calls ?? []) as [Record<string, unknown>, string][];
  return calls.filter(([fields]) => typeof fields === 'object' && 'dbCloseTimeoutMs' in fields);
}

/**
 * Resolve no próximo aviso de reconexão da conexão do Worker com a espera no
 * máximo (`WORKER_RECONNECT_MAX_DELAY_MS`): a tentativa seguinte só sai daqui
 * a pelo menos 1 s.
 */
function nextSlowReconnect(connection: Redis): Promise<void> {
  return new Promise((resolve) => {
    const onReconnecting = (delay: number) => {
      if (delay >= WORKER_RECONNECT_MAX_DELAY_MS) {
        connection.off('reconnecting', onReconnecting);
        resolve();
      }
    };
    connection.on('reconnecting', onReconnecting);
  });
}

describe('encerramento do worker com o Redis instável', () => {
  const proxy = useRedisProxy();

  beforeEach(() => {
    workerLog.warn?.mockClear();
  });

  it('encerramento normal com o Redis no ar: espera o job em andamento, grava a conclusão e não deixa nada aberto', async () => {
    const { handle, jobId, state } = await startMailWorker(1_500);
    const { elapsed, error } = await timed(handle.stop());
    expect(error).toBeNull();
    expect(state.finished).toBe(true);
    expect(elapsed).toBeGreaterThanOrEqual(1_000);
    expect(elapsed).toBeLessThan(3_500);
    // Nenhum timer nem socket do worker (Redis, Postgres) segurando o processo.
    const leftovers = async () => {
      for (let i = 0; i < 10; i++) {
        await sleep(100);
        const open = process
          .getActiveResourcesInfo()
          .filter((type) => type === 'Timeout' || type === 'TCPSocketWrap');
        if (open.length === 0) return open;
      }
      return process.getActiveResourcesInfo();
    };
    expect(await leftovers()).toEqual([]);
    expect(await jobState(jobId)).toBe('completed');
  });

  it('queda curta durante o encerramento: espera o job terminar e grava a conclusão na volta do Redis', async () => {
    const { handle, jobId, state } = await startMailWorker(3_000);
    const start = Date.now();
    const stopping = handle.stop();
    await sleep(200);
    await proxy().cut();
    await sleep(300);
    await proxy().restore();
    await stopping;
    // O processador não depende da conexão do Worker: não pode ser abandonado
    // no meio (efeito externo feito e estado não gravado).
    expect(state.finished).toBe(true);
    expect(Date.now() - start).toBeLessThan(6_000);
    // Sem isso o job ficaria `active` e rodaria de novo como travado.
    expect(await jobState(jobId)).toBe('completed');
  });

  it('Redis que volta depois do fim do job, dentro da espera pela reconexão: a conclusão é gravada', async () => {
    const { handle, jobId, state } = await startMailWorker(1_000, { reconnectGraceMs: 8_000 });
    const start = Date.now();
    const stopping = handle.stop();
    await sleep(200);
    await proxy().cut();
    await sleep(1_800);
    expect(state.finished).toBe(true);
    await proxy().restore();
    await stopping;
    expect(Date.now() - start).toBeGreaterThanOrEqual(2_000);
    expect(await jobState(jobId)).toBe('completed');
  });

  it('Redis fora por mais de 6 s que volta perto do fim da espera pela reconexão: a conclusão é gravada', async () => {
    // Backoff real da conexão do Worker. Com o padrão do ioredis (até 5 s +
    // 0–200 ms), depois de ~6,4 s de queda a tentativa seguinte só sairia
    // ~5 s depois, com a espera já encerrada: o job ficaria `active`.
    const { handle, jobId, state } = await startMailWorker(1_000, { reconnectGraceMs: 9_500 });
    const stopping = handle.stop();
    await sleep(200);
    await proxy().cut();
    await sleep(8_000);
    expect(state.finished).toBe(true);
    // A espera pela reconexão termina em finishedAt + 9,5 s (~2,3 s depois daqui).
    await proxy().restore();
    await stopping;
    const stoppedAt = Date.now();
    expect(await jobState(jobId)).toBe('completed');
    // Gravou na volta do Redis, não desistiu no fim da espera.
    expect(stoppedAt).toBeLessThan(state.finishedAt + 9_500);
  });

  it('Redis que volta no fim da espera pela reconexão, antes da tentativa seguinte: a conclusão é gravada', async () => {
    // A espera (300 ms) começa quando o processador termina e acaba antes da
    // próxima tentativa de reconexão (≥ 1 s); o Redis volta no meio dela.
    // Sem esperar o resultado dessa tentativa, o worker desistiria com o
    // Redis já no ar e o job ficaria `active`.
    const { handle, jobId, state, release } = await startMailWorker(60_000, {
      reconnectGraceMs: 300,
    });
    await proxy().cut();
    await nextSlowReconnect(handle.connection);
    const stopping = handle.stop();
    release();
    await sleep(150);
    await proxy().restore();
    const { elapsed, error } = await timed(stopping);
    expect(error).toBeNull();
    expect(state.finished).toBe(true);
    expect(elapsed).toBeLessThan(3_000);
    expect(await jobState(jobId)).toBe('completed');
  });

  it('Redis que volta no fim do prazo do encerramento, antes da tentativa seguinte: a conclusão é gravada', async () => {
    // Mesmo caso no prazo (300 ms), com a espera pela reconexão longa.
    const { handle, jobId, state, release } = await startMailWorker(60_000, {
      jobsTimeoutMs: 300,
    });
    await proxy().cut();
    await nextSlowReconnect(handle.connection);
    const stopping = handle.stop();
    release();
    await sleep(150);
    await proxy().restore();
    const { elapsed, error } = await timed(stopping);
    expect(error).toBeNull();
    expect(state.finished).toBe(true);
    expect(elapsed).toBeLessThan(3_000);
    expect(await jobState(jobId)).toBe('completed');
  });

  it('Redis que cai durante o encerramento e não volta: espera o job terminar e desiste depois da espera pela reconexão', async () => {
    const { handle, jobId, state } = await startMailWorker(3_000, { reconnectGraceMs: 1_000 });
    const start = Date.now();
    const stopping = handle.stop();
    await sleep(200);
    await proxy().cut();
    await stopping;
    const elapsed = Date.now() - start;
    expect(state.finished).toBe(true);
    // ~3 s do job + 1 s de espera pela reconexão (sem limite, esperaria a
    // volta do Redis até o tempo limite de 60 s e sairia com erro).
    expect(elapsed).toBeGreaterThanOrEqual(3_500);
    expect(elapsed).toBeLessThan(7_000);
    // A conclusão não foi gravada: o job segue ativo e volta como travado.
    await proxy().restore();
    expect(await jobState(jobId)).toBe('active');
  });

  it('o worker encerra na hora se o Redis já está fora no SIGTERM e não há job em andamento', async () => {
    const handle = await startWorker({ processors: {}, schedulers: [], queues: [QueueName.Mail] });
    await proxy().cut();
    // Mais que o bloqueio da busca de job (5 s + 1 s de folga do BullMQ):
    // depois dele o Worker fica com uma busca guardada na conexão, e o
    // `close()` esperaria a volta do Redis por ela, sem nada a gravar.
    await sleep(7_000);
    const { elapsed, error } = await timed(handle.stop());
    expect(error).toBeNull();
    expect(elapsed).toBeLessThan(3_000);
  });

  it('Redis já fora no SIGTERM com job em andamento: espera o job terminar antes de sair', async () => {
    const { handle, state } = await startMailWorker(3_000, { reconnectGraceMs: 1_000 });
    await proxy().cut();
    await sleep(500);
    const { elapsed, error } = await timed(handle.stop());
    expect(error).toBeNull();
    expect(state.finished).toBe(true);
    // ~2,5 s que faltam do job + 1 s de espera pela reconexão.
    expect(elapsed).toBeGreaterThanOrEqual(3_000);
    expect(elapsed).toBeLessThan(6_000);
  });

  it('job que passa do prazo do encerramento é abandonado no prazo, sem esperar o tempo limite', async () => {
    const { handle, jobId, state, release } = await startMailWorker(60_000, {
      jobsTimeoutMs: 1_000,
    });
    const { elapsed, error } = await timed(handle.stop());
    expect(error).toBeNull();
    expect(state.finished).toBe(false);
    // 1 s de prazo + até 2 s para os Workers fecharem depois de soltos.
    expect(elapsed).toBeGreaterThanOrEqual(1_000);
    expect(elapsed).toBeLessThan(4_500);
    release();
    expect(await jobState(jobId)).toBe('active');
  });

  it('job abandonado no prazo que segura uma conexão do banco não prende o encerramento', async () => {
    // Sem limite, o pool.end() esperaria o processador devolver a conexão.
    const { handle, state, release } = await startMailWorker(
      6_000,
      { jobsTimeoutMs: 1_000, dbCloseTimeoutMs: 500 },
      { holdDbConnection: true },
    );
    const { elapsed, error } = await timed(handle.stop());
    expect(error).toBeNull();
    expect(state.finished).toBe(false);
    // 1 s de prazo + até 2 s para os Workers soltarem + 0,5 s para o banco.
    expect(elapsed).toBeGreaterThanOrEqual(1_000);
    expect(elapsed).toBeLessThan(4_500);
    const warnings = dbCloseWarnings();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.[0]).toMatchObject({ running: 1 });
    expect(warnings[0]?.[1]).toContain('job abandonado');
    release();
    await vi.waitFor(() => expect(state.finished).toBe(true));
  });

  it('Postgres que não fecha no prazo sem job em andamento: sai no prazo e o aviso não culpa um job', async () => {
    const { handle, state } = await startMailWorker(200, { dbCloseTimeoutMs: 500 });
    // Conexão emprestada fora de qualquer job (como um Postgres lento): o
    // pool.end() espera ela voltar.
    const client = await getPool().connect();
    try {
      const { elapsed, error } = await timed(handle.stop());
      expect(error).toBeNull();
      expect(state.finished).toBe(true);
      expect(elapsed).toBeGreaterThanOrEqual(500);
      expect(elapsed).toBeLessThan(2_500);
    } finally {
      client.release();
    }
    const warnings = dbCloseWarnings();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.[0]).toMatchObject({ running: 0 });
    expect(warnings[0]?.[1]).not.toContain('job abandonado');
  });

  it('Redis travado (conexão pronta que não responde) no encerramento: sai no prazo', async () => {
    const { handle, state } = await startMailWorker(300, { jobsTimeoutMs: 1_500 });
    proxy().stall();
    const { elapsed, error } = await timed(handle.stop());
    expect(error).toBeNull();
    expect(state.finished).toBe(true);
    // 1,5 s de prazo + QUIT da conexão compartilhada (até 2 s), também travada.
    expect(elapsed).toBeGreaterThanOrEqual(1_500);
    expect(elapsed).toBeLessThan(5_000);
  });
});
