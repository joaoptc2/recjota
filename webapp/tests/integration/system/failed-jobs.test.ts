import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RATE_LIMITS } from '@/server/auth/rate-limit';
import { getDb, withTransaction } from '@/server/db/client';
import { posts, ReportRequestStatus, reportRequests, reports } from '@/server/db/schema';
import {
  enqueue,
  getQueue,
  getRedis,
  type JobData,
  JobName,
  QUEUE_NAMES,
  QueueName,
  whenRedisReady,
} from '@/server/jobs/queues';
import { ForbiddenError, NotFoundError, RateLimitedError } from '@/server/lib/errors';
import { mailDeliveredKey, processSendMail } from '@/server/mail/processor';
import { clearSentMail, sentMail } from '@/server/mail/transport';
import { runGenerateMonthlyReport } from '@/server/modules/reports/generation';
import type { PdfRenderer } from '@/server/modules/reports/pdf';
import { lockReportMonth, openReportRequest } from '@/server/modules/reports/records';
import {
  FailedJobGoneError,
  retryFailedJob,
} from '@/server/modules/system/actions/retry-failed-job';
import { readQueueHealth } from '@/server/modules/system/failed-jobs';
import { PostStatus, RoleName } from '@/shared/enums';
import { FAILED_JOBS_LIST_LIMIT } from '@/shared/rules/system-health';
import { startWorker, type WorkerHandle } from '@/worker/main';
import { processors } from '@/worker/processors';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createPost, createSocialAccount, createUser } from '../../helpers/factories';
import { createFailedJobs, obliterateQueues, setFailedAt } from '../../helpers/failed-jobs';
import { mockFetch } from '../../helpers/http';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Jobs falhados e "Tentar de novo" (`RetryFailedJob` + `AgencySettingsPageTest` do Laravel;
 * ARQUITETURA §29): jobs falhos de verdade no BullMQ, com Postgres e Redis reais.
 */

let handle: WorkerHandle | undefined;
setupTemporaryStorage('rj-failed-jobs-');
type MonthlyJobData = JobData<typeof JobName.GenerateMonthlyReport>;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  await obliterateQueues(QUEUE_NAMES);
  clearSentMail();
});

afterEach(async () => {
  await handle?.stop();
  handle = undefined;
  vi.restoreAllMocks();
});

const ALERT = {
  title: 'Teste',
  message: 'Mensagem do alerta.',
  action: 'Abrir Configurações',
  url: 'http://localhost:3000/painel/configuracoes',
};

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

/** Espera os jobs saírem da espera e terminarem no worker de teste. */
async function waitUntilIdle(queue: QueueName) {
  await vi.waitFor(
    async () => {
      const counts = await getQueue(queue).getJobCounts('waiting', 'active', 'prioritized');
      expect(counts.waiting + counts.active + counts.prioritized).toBe(0);
    },
    { timeout: 10_000, interval: 50 },
  );
}

describe('lista de jobs falhados (Configurações → Saúde do sistema)', () => {
  it('nome, fila, quando falhou e o erro limpo e cortado; nunca o payload; do mais novo ao mais velho, 10 no máximo, de todas as filas', async () => {
    const jobs = await createFailedJobs([
      {
        name: JobName.CleanupTempMedia,
        payload: {},
        message: `RuntimeError Boom ?access_token=IGAAsegredo123456789 para ana@cliente.com.br ${'x'.repeat(300)}`,
      },
      {
        name: JobName.SendMail,
        payload: { template: 'convite', to: ['privado@cliente.com.br'], data: { segredo: 's3' } },
        message: 'Falha no SMTP',
      },
    ]);
    await setFailedAt(QueueName.Default, String(jobs[0]?.id), new Date('2026-12-01T10:00:00Z'));
    await setFailedAt(QueueName.Mail, String(jobs[1]?.id), new Date('2026-12-01T11:00:00Z'));
    const read = await readQueueHealth();
    if (read.status !== 'ok') throw new Error('fila indisponível');
    expect(read.failedTotal).toBe(2);
    // A tela mostra os 10 mais recentes (FAILED_JOBS_LIST_LIMIT); com limite 1, só o mais novo.
    expect(FAILED_JOBS_LIST_LIMIT).toBe(10);
    const one = await readQueueHealth({ limit: 1 });
    expect(one.status === 'ok' && one.failed.map((job) => job.name)).toEqual(['send-mail']);
    expect(one.status === 'ok' && one.failedTotal).toBe(2);
    expect(read.failed.map((job) => [job.name, job.queue])).toEqual([
      ['send-mail', 'mail'],
      ['cleanup-temp-media', 'default'],
    ]);
    expect(read.failed[1]?.failedAt.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(read.failed[1]?.ref).toBe(`default:${jobs[0]?.id}`);
    const error = read.failed[1]?.error ?? '';
    expect(error.startsWith('Error: RuntimeError Boom')).toBe(true);
    expect(error).not.toContain('IGAAsegredo123456789');
    expect(error).not.toContain('ana@cliente.com.br');
    expect(Array.from(error).length).toBeLessThanOrEqual(200);
    // Nada do payload em lugar nenhum do que a tela recebe.
    const serialized = JSON.stringify(read);
    expect(serialized).not.toContain('privado@cliente.com.br');
    expect(serialized).not.toContain('s3');
  });

  it('tamanho da fila: com 1 job esperando, a fila é 1 (CLIENTES-226); Redis fora → indisponível, nunca zero', async () => {
    await enqueue(JobName.CleanupTempMedia, {});
    const read = await readQueueHealth();
    expect(read).toMatchObject({ status: 'ok', waiting: 1, failedTotal: 0, failed: [] });

    await whenRedisReady(getRedis());
    vi.spyOn(getQueue(QueueName.Mail), 'getFailedCount').mockRejectedValue(new Error('fora'));
    expect(await readQueueHealth()).toEqual({ status: 'unavailable' });
  });
});

describe('"Tentar de novo" (retryFailedJob)', () => {
  it('reenfileira o job falhado: a mensagem tem o id, o job sai dos falhados e há 1 job na fila (CLIENTES-227, CLIENTES-228)', async () => {
    const [job] = await createFailedJobs([{ name: JobName.CleanupTempMedia, payload: {} }]);
    const ref = `default:${job?.id}`;
    const result = await retryFailedJob(await owner(), { ref });
    expect(result.message).toBe(
      `Job cleanup-temp-media (${job?.id}) devolvido à fila default. O worker o processa em instantes; se falhar de novo, ele volta para esta lista.`,
    );
    const queue = getQueue(QueueName.Default);
    expect(await queue.getFailedCount()).toBe(0);
    expect(await queue.getWaitingCount()).toBe(1);
    const read = await readQueueHealth();
    expect(read).toMatchObject({ status: 'ok', failed: [], waiting: 1 });
  });

  it('só owner e admin (create em Setting): gestor, criador e usuário do cliente → 403, antes de olhar o job (AUTH-167, CLIENTES-124)', async () => {
    const [job] = await createFailedJobs([{ name: JobName.CleanupTempMedia, payload: {} }]);
    const client = await createClient();
    for (const role of [RoleName.Gestor, RoleName.Criador, RoleName.ClientAdmin]) {
      const user = await createUser({ role, clients: [client] });
      await expect(
        retryFailedJob(await contextFor(user), { ref: `default:${job?.id}` }),
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(await getQueue(QueueName.Default).getFailedCount()).toBe(1);
    const admin = await contextFor(await createUser({ role: RoleName.Admin }));
    await expect(retryFailedJob(admin, { ref: `default:${job?.id}` })).resolves.toMatchObject({
      queue: 'default',
    });
  });

  it('job que já saiu da lista: a mensagem do Laravel; referência malformada: não encontrado', async () => {
    const ctx = await owner();
    await expect(retryFailedJob(ctx, { ref: 'default:999999' })).rejects.toThrow(
      'Este job já saiu da lista de falhados — talvez outra pessoa o tenha reenfileirado.',
    );
    for (const ref of ['outra:1', 'default:', 'default:a b', 'default:../x/1', 'mail\u0000:1']) {
      await expect(retryFailedJob(ctx, { ref })).rejects.toBeInstanceOf(NotFoundError);
    }
    for (const ref of ['x'.repeat(300), '\u0000', 42]) {
      await expect(retryFailedJob(ctx, { ref })).rejects.toThrow(
        'Job não encontrado. Recarregue a página para ver a lista atual.',
      );
    }
    // Um job que não está falho (esperando) também "já saiu da lista".
    const waiting = await enqueue(JobName.CleanupTempMedia, {});
    await expect(retryFailedJob(ctx, { ref: `default:${waiting.id}` })).rejects.toBeInstanceOf(
      FailedJobGoneError,
    );
  });

  it('clique duplo ou duas pessoas ao mesmo tempo: o job volta à fila uma vez só; o outro recebe 409', async () => {
    const [job] = await createFailedJobs([{ name: JobName.CleanupTempMedia, payload: {} }]);
    const ref = `default:${job?.id}`;
    const [a, b] = await Promise.all([
      owner(),
      contextFor(await createUser({ role: RoleName.Admin })),
    ]);
    const outcomes = await Promise.allSettled([
      retryFailedJob(a, { ref }),
      retryFailedJob(b, { ref }),
      retryFailedJob(a, { ref }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
    );
    expect(rejected).toHaveLength(2);
    for (const outcome of rejected) {
      expect(outcome.reason).toBeInstanceOf(FailedJobGoneError);
      expect((outcome.reason as FailedJobGoneError).status).toBe(409);
    }
    expect(await getQueue(QueueName.Default).getWaitingCount()).toBe(1);
  });

  it('limite de 30 por usuário em 10 min', async () => {
    const user = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(user);
    await whenRedisReady(getRedis());
    for (let i = 0; i < RATE_LIMITS.failedJobRetry.max; i += 1) {
      await expect(retryFailedJob(ctx, { ref: `default:nao-existe-${i}` })).rejects.toBeInstanceOf(
        FailedJobGoneError,
      );
    }
    const blocked = retryFailedJob(ctx, { ref: 'default:nao-existe-final' });
    await expect(blocked).rejects.toBeInstanceOf(RateLimitedError);
    await expect(blocked).rejects.toThrow(/Muitas tentativas de reenfileirar em pouco tempo/);
  });

  it('reenfileirar a publicação de um post que já saiu publicado não publica de novo (nenhuma chamada à Meta)', async () => {
    const client = await createClient();
    const account = await createSocialAccount({ clientId: client.id });
    const post = await createPost({
      clientId: client.id,
      socialAccountId: account.id,
      state: 'published',
      externalContainerId: '17889615691921',
      externalPostId: '17895695668004550',
      currentVersion: 1,
    });
    const [job] = await createFailedJobs([
      { name: JobName.PublishContainer, payload: { postId: post.id, version: 1 }, message: 'pool' },
    ]);
    const http = mockFetch();
    await retryFailedJob(await owner(), { ref: `publishing:${job?.id}` });
    handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Publishing] });
    await waitUntilIdle(QueueName.Publishing);
    const finished = await getQueue(QueueName.Publishing).getJob(String(job?.id));
    expect(await finished?.getState()).toBe('completed');
    expect(finished?.returnvalue).toBe('stale');
    expect(http.calls()).toEqual([]);
    const [after] = await getDb().select().from(posts).where(eq(posts.id, post.id));
    expect(after?.status).toBe(PostStatus.Published);
    expect(after?.externalPostId).toBe('17895695668004550');
  });

  it('reenfileirar o PDF mensal que falhou reabre o pedido e gera de verdade (o job falho marcou o pedido como falho); pedido já trocado por outro: mensagem própria e o job só sai da lista', async () => {
    const client = await createClient({ name: 'Padaria Central' });
    await createSocialAccount({ clientId: client.id });
    const month = '2026-11';
    const openRequest = () =>
      withTransaction(async (tx) => {
        await lockReportMonth(tx, client.id, month);
        return (
          await openReportRequest(tx, {
            clientId: client.id,
            month,
            requestedBy: null,
            send: false,
            now: new Date(),
          })
        ).request;
      });
    const renderer = (ok: boolean): PdfRenderer => ({
      async render() {
        if (!ok) throw new Error('Chromium caiu');
        return { pdf: Buffer.from(`%PDF-1.4\n${'x'.repeat(2000)}\n%%EOF`), blockedRequests: [] };
      },
    });
    const request = await openRequest();
    const [job] = await createFailedJobs([
      {
        name: JobName.GenerateMonthlyReport,
        payload: {
          clientId: client.id,
          month,
          send: false,
          requestId: request.id,
          generatedBy: null,
        },
        // O processador real com o Chromium caindo: marca o pedido como falho e lança.
        before: (data, { logger }) =>
          runGenerateMonthlyReport(data as MonthlyJobData, { logger, renderer: renderer(false) }),
      },
    ]);
    const [failedRequest] = await getDb()
      .select()
      .from(reportRequests)
      .where(eq(reportRequests.id, request.id));
    expect(failedRequest?.status).toBe(ReportRequestStatus.Failed);

    const ctx = await owner();
    const result = await retryFailedJob(ctx, { ref: `reports:${job?.id}` });
    expect(result.message).toContain('O worker o processa em instantes');
    const [reopened] = await getDb()
      .select()
      .from(reportRequests)
      .where(eq(reportRequests.id, request.id));
    expect(reopened).toMatchObject({ status: ReportRequestStatus.Pending, errorMessage: null });

    handle = await startWorker({
      processors: {
        [JobName.GenerateMonthlyReport]: (data, { logger }) =>
          runGenerateMonthlyReport(data, { logger, renderer: renderer(true) }),
      },
      schedulers: [],
      queues: [QueueName.Reports],
    });
    await waitUntilIdle(QueueName.Reports);
    const done = await getQueue(QueueName.Reports).getJob(String(job?.id));
    expect(done?.returnvalue).toBe('generated');
    expect(
      await getDb().select({ id: reports.id }).from(reports).where(eq(reports.clientId, client.id)),
    ).toHaveLength(1);
    await handle.stop();
    handle = undefined;

    // Pedido falho já trocado por outro (um "Gerar PDF" depois da falha): nada a reabrir.
    const second = await openRequest();
    const [again] = await createFailedJobs([
      {
        name: JobName.GenerateMonthlyReport,
        payload: {
          clientId: client.id,
          month,
          send: false,
          requestId: second.id,
          generatedBy: null,
        },
        before: (data, { logger }) =>
          runGenerateMonthlyReport(data as MonthlyJobData, { logger, renderer: renderer(false) }),
      },
    ]);
    await getDb().delete(reportRequests).where(eq(reportRequests.id, second.id));
    const resolved = await retryFailedJob(ctx, { ref: `reports:${again?.id}` });
    expect(resolved.message).toBe(
      `Job generate-monthly-report (${again?.id}) devolvido à fila reports, mas o PDF desse mês já foi pedido de novo ou não é mais necessário: ele só sai desta lista. Acompanhe o PDF em Relatórios ("Gerar PDF" pede outro).`,
    );
    expect(await getQueue(QueueName.Reports).getFailedCount()).toBe(0);
  });

  it('reenfileirar um e-mail que falhou depois de entregue (marca de entregue) não manda de novo; o que falhou antes de entregar sai uma vez', async () => {
    // 1) Falhou ANTES de entregar (SMTP fora): o "Tentar de novo" entrega uma vez.
    const [beforeDelivery] = await createFailedJobs([
      {
        name: JobName.SendMail,
        payload: { template: 'system-alert', to: ['a@agencia.test'], data: ALERT },
        message: 'SMTP fora do ar',
      },
    ]);
    expect(sentMail()).toHaveLength(0);
    // 2) Falhou DEPOIS de entregar (o processador real entregou e algo lançou em seguida).
    const [afterDelivery] = await createFailedJobs([
      {
        name: JobName.SendMail,
        payload: { template: 'system-alert', to: ['b@agencia.test'], data: ALERT },
        before: processSendMail,
        message: 'depois da entrega',
      },
    ]);
    expect(sentMail().map((mail) => mail.to)).toEqual([['b@agencia.test']]);
    await whenRedisReady(getRedis());
    expect(
      await getRedis().exists(
        mailDeliveredKey({
          id: afterDelivery?.id,
          queueName: QueueName.Mail,
          timestamp: afterDelivery?.timestamp ?? 0,
        }) ?? '',
      ),
    ).toBe(1);

    const ctx = await owner();
    await retryFailedJob(ctx, { ref: `mail:${beforeDelivery?.id}` });
    await retryFailedJob(ctx, { ref: `mail:${afterDelivery?.id}` });
    handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Mail] });
    await waitUntilIdle(QueueName.Mail);
    // a@ recebeu uma vez (agora); b@ continua com a entrega única de antes.
    expect(
      sentMail()
        .map((mail) => mail.to.join(','))
        .sort(),
    ).toEqual(['a@agencia.test', 'b@agencia.test']);
    const again = await getQueue(QueueName.Mail).getJob(String(afterDelivery?.id));
    expect(again?.returnvalue).toEqual({ sent: 0, alreadyDelivered: true });
    // Concluídos: um novo "Tentar de novo" já não tem o que reenfileirar.
    await expect(retryFailedJob(ctx, { ref: `mail:${beforeDelivery?.id}` })).rejects.toBeInstanceOf(
      FailedJobGoneError,
    );
  });

  it('a marca de entregue é do job (id e instante de criação): com o contador de ids da fila zerado (fila apagada numa manutenção) e as marcas ainda no Redis, o e-mail novo com o id reaproveitado sai', async () => {
    const mail = (to: string) => ({ template: 'system-alert' as const, to: [to], data: ALERT });
    handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Mail] });
    const first = await enqueue(JobName.SendMail, mail('antes@agencia.test'));
    await waitUntilIdle(QueueName.Mail);
    expect(sentMail().map((sent) => sent.to)).toEqual([['antes@agencia.test']]);
    await handle.stop();
    handle = undefined;

    // A fila é apagada (o contador de ids volta do zero); as marcas de entregue ficam.
    await getQueue(QueueName.Mail).obliterate({ force: true });
    await vi.waitFor(async () => {
      // O job seguinte pode nascer no mesmo milissegundo; espera para o instante mudar.
      expect(Date.now()).toBeGreaterThan(first.timestamp);
    });
    handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Mail] });
    const second = await enqueue(JobName.SendMail, mail('depois@agencia.test'));
    expect(second.id).toBe(first.id);
    await waitUntilIdle(QueueName.Mail);
    expect(sentMail().map((sent) => sent.to)).toEqual([
      ['antes@agencia.test'],
      ['depois@agencia.test'],
    ]);
  });
});
