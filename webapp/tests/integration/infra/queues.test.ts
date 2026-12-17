import { afterEach, describe, expect, it } from 'vitest';
import {
  enqueue,
  getQueue,
  getRedis,
  JobName,
  JobPayloadError,
  jobIdFor,
  QueueName,
  queuePrefix,
  whenRedisReady,
} from '@/server/jobs/queues';
import { defineScheduler, syncSchedulers } from '@/server/jobs/schedulers';
import { startWorker, type WorkerHandle } from '@/worker/main';
import type { ProcessorRegistry } from '@/worker/processors';
import { resetRedis, testDatabaseName } from '../../helpers/db';

let handle: WorkerHandle | undefined;

afterEach(async () => {
  await handle?.stop();
  handle = undefined;
  await resetRedis();
});

describe('filas (Redis real)', () => {
  it('usa o prefixo exclusivo deste processo de teste', async () => {
    expect(queuePrefix()).toBe(`${testDatabaseName()}:bull`);
    // A conexão não tem fila offline: comando direto espera ela ficar pronta.
    await whenRedisReady(getRedis());
    expect(await getRedis().ping()).toBe('PONG');
  });

  it('recusa payload inválido antes de enfileirar', async () => {
    await expect(
      enqueue(JobName.CreateContainer, { postId: 0, version: 1 }),
    ).rejects.toBeInstanceOf(JobPayloadError);
    expect(await getQueue(QueueName.Publishing).count()).toBe(0);
  });

  it('o mesmo id de job não entra duas vezes (idempotência)', async () => {
    const jobId = jobIdFor(JobName.CreateContainer, 7, 2);
    await enqueue(JobName.CreateContainer, { postId: 7, version: 2 }, { jobId, delay: 60_000 });
    await enqueue(JobName.CreateContainer, { postId: 7, version: 2 }, { jobId, delay: 60_000 });
    const queue = getQueue(QueueName.Publishing);
    expect(await queue.getDelayedCount()).toBe(1);
    const job = await queue.getJob(jobId);
    expect(job?.opts.attempts).toBe(1);
  });
});

describe('worker', () => {
  it('processa o job com o payload validado e o processador registrado', async () => {
    const received: unknown[] = [];
    let resolveDone: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const processors: ProcessorRegistry = {
      [JobName.SendMail]: async (data) => {
        received.push(data);
        resolveDone();
        return { sent: 'to' in data ? data.to.length : 0 };
      },
    };
    handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Mail] });
    await enqueue(JobName.SendMail, { template: 'convite', to: ['ana@agencia.com.br'] });
    await done;
    expect(received).toEqual([{ template: 'convite', to: ['ana@agencia.com.br'], data: {} }]);
  });

  it('job sem processador falha sem nova tentativa', async () => {
    handle = await startWorker({ processors: {}, schedulers: [], queues: [QueueName.Default] });
    const worker = handle.workers[0];
    const failed = new Promise<string>((resolve) => {
      worker?.on('failed', (_job, error) => resolve(error.message));
    });
    const job = await enqueue(JobName.CleanupLogs, {});
    expect(await failed).toMatch(/Nenhum processador registrado para "cleanup-logs"/);
    const stored = await getQueue(QueueName.Default).getJob(job.id ?? '');
    expect(stored?.attemptsMade).toBe(1);
  });
});

describe('agendadores', () => {
  it('sincroniza a lista declarativa: cria, atualiza e remove órfãos', async () => {
    const first = await syncSchedulers([
      defineScheduler({
        id: 'batimento',
        job: JobName.Heartbeat,
        payload: {},
        every: 5 * 60_000,
        description: 'grava batimento do worker',
      }),
      defineScheduler({
        id: 'limpar-logs',
        job: JobName.CleanupLogs,
        payload: {},
        pattern: '50 2 * * *',
        description: 'limpa logs antigos',
      }),
    ]);
    expect(first.upserted.sort()).toEqual(['batimento', 'limpar-logs']);
    // Cada agendador na fila do job: o batimento na fila própria `system` (§29).
    const schedulers = await getQueue(QueueName.Default).getJobSchedulers();
    expect(schedulers.map((scheduler) => scheduler.key)).toEqual(['limpar-logs']);
    expect(
      (await getQueue(QueueName.System).getJobSchedulers()).map((scheduler) => scheduler.key),
    ).toEqual(['batimento']);
    const cron = schedulers.find((scheduler) => scheduler.key === 'limpar-logs');
    expect(cron?.pattern).toBe('50 2 * * *');
    expect(cron?.tz).toBe('UTC');

    const second = await syncSchedulers([
      defineScheduler({
        id: 'batimento',
        job: JobName.Heartbeat,
        payload: {},
        every: 5 * 60_000,
        description: 'grava batimento do worker',
      }),
    ]);
    expect(second.removed).toEqual(['limpar-logs']);
    expect(await getQueue(QueueName.Default).getJobSchedulers()).toHaveLength(0);
    expect(await getQueue(QueueName.System).getJobSchedulers()).toHaveLength(1);
  });

  it('um agendador que mudou de fila (o batimento saiu da default para a system) sai da fila antiga na sincronização, sem bater duas vezes', async () => {
    // Instalação anterior: o batimento estava na fila `default`.
    await getQueue(QueueName.Default).upsertJobScheduler(
      'batimento',
      { pattern: '*/5 * * * *', tz: 'UTC' },
      { name: JobName.Heartbeat, data: {} },
    );
    const result = await syncSchedulers([
      defineScheduler({
        id: 'batimento',
        job: JobName.Heartbeat,
        payload: {},
        pattern: '*/5 * * * *',
        description: 'grava batimento do worker',
      }),
    ]);
    expect(result.removed).toEqual(['batimento']);
    expect(await getQueue(QueueName.Default).getJobSchedulers()).toHaveLength(0);
    expect(
      (await getQueue(QueueName.System).getJobSchedulers()).map((scheduler) => scheduler.key),
    ).toEqual(['batimento']);
  });

  it('recusa agendamento duplicado', async () => {
    const definition = defineScheduler({
      id: 'x',
      job: JobName.Heartbeat,
      payload: {},
      every: 60_000,
      description: 'x',
    });
    await expect(syncSchedulers([definition, definition])).rejects.toThrow(/duplicado/);
  });
});
