import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeQueues, enqueue, getQueue, getRedis, JobName, QueueName } from '@/server/jobs/queues';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import { type StartWorkerOptions, startWorker } from '@/worker/main';
import { resetRedis } from '../../helpers/db';
import { startTcpProxy, type TcpProxy } from '../../helpers/tcp-proxy';

/**
 * Encerramento do worker (SIGTERM) com o Redis caindo, voltando ou travando
 * (proxy TCP entre o worker e o Redis de teste). O processador de um job não
 * usa a conexão do Worker (chama API, grava no banco): ele nunca pode ser
 * abandonado no meio por causa do Redis, só pelo prazo do encerramento.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function timed<T>(promise: Promise<T>): Promise<{ elapsed: number; error: unknown }> {
  const start = Date.now();
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  return { elapsed: Date.now() - start, error };
}

/** Espera a conexão compartilhada voltar (reconexão com espera de até ~5 s). */
async function waitUntilRedisBack(): Promise<void> {
  await vi.waitFor(() => expect(getRedis().status).toBe('ready'), {
    timeout: 12_000,
    interval: 50,
  });
}

describe('encerramento do worker com o Redis instável', () => {
  let proxy: TcpProxy;

  beforeEach(async () => {
    await resetRedis();
    proxy = await startTcpProxy(getEnv().REDIS_URL);
    vi.stubEnv('REDIS_URL', proxy.url);
    resetEnvCache();
  });

  afterEach(async () => {
    await proxy.restore();
    await closeQueues();
    await proxy.close();
    vi.unstubAllEnvs();
    resetEnvCache();
    await resetRedis();
  });

  /**
   * Worker só da fila de e-mail com um processador SendMail controlado: dura
   * `ms` ou até `release()`. `finished` diz se ele já terminou.
   */
  async function startMailWorker(ms: number, shutdown: StartWorkerOptions['shutdown'] = {}) {
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = { finished: false };
    const handle = await startWorker({
      processors: {
        [JobName.SendMail]: async () => {
          markStarted();
          await Promise.race([sleep(ms), released]);
          state.finished = true;
          return {};
        },
      },
      schedulers: [],
      queues: [QueueName.Mail],
      shutdown,
    });
    const job = await enqueue(JobName.SendMail, { template: 'convite', to: ['ana@agencia.test'] });
    await started;
    return { handle, jobId: job.id as string, state, release };
  }

  /** Estado do job no Redis (com o proxy restaurado). */
  async function jobState(jobId: string): Promise<string> {
    await waitUntilRedisBack();
    return getQueue(QueueName.Mail).getJobState(jobId);
  }

  it('queda curta durante o encerramento: espera o job terminar e grava a conclusão na volta do Redis', async () => {
    const { handle, jobId, state } = await startMailWorker(3_000);
    const start = Date.now();
    const stopping = handle.stop();
    await sleep(200);
    await proxy.cut();
    await sleep(300);
    await proxy.restore();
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
    await proxy.cut();
    await sleep(1_800);
    expect(state.finished).toBe(true);
    await proxy.restore();
    await stopping;
    expect(Date.now() - start).toBeGreaterThanOrEqual(2_000);
    expect(await jobState(jobId)).toBe('completed');
  });

  it('Redis que cai durante o encerramento e não volta: espera o job terminar e desiste depois da espera pela reconexão', async () => {
    const { handle, jobId, state } = await startMailWorker(3_000, { reconnectGraceMs: 1_000 });
    const start = Date.now();
    const stopping = handle.stop();
    await sleep(200);
    await proxy.cut();
    await stopping;
    const elapsed = Date.now() - start;
    expect(state.finished).toBe(true);
    // ~3 s do job + 1 s de espera pela reconexão (sem limite, esperaria a
    // volta do Redis até o tempo limite de 60 s e sairia com erro).
    expect(elapsed).toBeGreaterThanOrEqual(3_500);
    expect(elapsed).toBeLessThan(7_000);
    // A conclusão não foi gravada: o job segue ativo e volta como travado.
    await proxy.restore();
    expect(await jobState(jobId)).toBe('active');
  });

  it('o worker encerra na hora se o Redis já está fora no SIGTERM e não há job em andamento', async () => {
    const handle = await startWorker({ processors: {}, schedulers: [], queues: [QueueName.Mail] });
    await proxy.cut();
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
    await proxy.cut();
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

  it('Redis travado (conexão pronta que não responde) no encerramento: sai no prazo', async () => {
    const { handle, state } = await startMailWorker(300, { jobsTimeoutMs: 1_500 });
    proxy.stall();
    const { elapsed, error } = await timed(handle.stop());
    expect(error).toBeNull();
    expect(state.finished).toBe(true);
    // 1,5 s de prazo + QUIT da conexão compartilhada (até 2 s), também travada.
    expect(elapsed).toBeGreaterThanOrEqual(1_500);
    expect(elapsed).toBeLessThan(5_000);
  });
});
