import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { clients, settings } from '@/server/db/schema';
import { getQueue, JobName, parseJobPayload, QueueName } from '@/server/jobs/queues';
import { createLogger } from '@/server/lib/logger';
import { AGENCY_SETTING_KEYS, getAgencyBranding } from '@/server/mail/branding';
import { deliverMail, processSendMail } from '@/server/mail/processor';
import { sendMail } from '@/server/mail/send';
import { clearSentMail, sentMail } from '@/server/mail/transport';
import { eraseClient } from '@/server/modules/lgpd/erase';
import { invalidateAgencySettingsCache } from '@/server/modules/settings/agency';
import { retryFailedJob } from '@/server/modules/system/actions/retry-failed-job';
import { RoleName } from '@/shared/enums';
import { startWorker, type WorkerHandle } from '@/worker/main';
import { processors } from '@/worker/processors';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { createFailedJobs, takeActiveJob } from '../../helpers/failed-jobs';
import { captureLogger } from '../../helpers/log-capture';

const INVITE = {
  acceptUrl: 'http://localhost:3000/convite/abc123',
  inviterName: 'Dona Ana',
  roleLabel: 'Gestor de contas',
  clientName: null,
  expiresAt: '2026-12-08T15:30:00.000Z',
  timezone: 'America/Sao_Paulo',
};

let handle: WorkerHandle | undefined;

describe('e-mail (fila mail + worker)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    clearSentMail();
  });

  afterEach(async () => {
    await handle?.stop();
    handle = undefined;
  });

  it('sendMail enfileira; o processador registrado no worker monta e entrega pelo transporte', async () => {
    expect(processors['send-mail']).toBeTypeOf('function');
    await sendMail('user-invited', 'novo@agencia.test', INVITE);
    const queue = getQueue(QueueName.Mail);
    expect(await queue.getWaitingCount()).toBe(1);

    handle = await startWorker({ schedulers: [], queues: [QueueName.Mail] });
    const deadline = Date.now() + 10_000;
    while (sentMail().length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const [mail] = sentMail();
    expect(mail).toMatchObject({
      template: 'user-invited',
      to: ['novo@agencia.test'],
      subject: 'Convite para o Recjota',
      from: 'Recjota <nao-responda@localhost>',
    });
    // Vencimento no fuso do convite (UTC-3): 15:30Z → 12:30.
    expect(mail?.text).toContain('vale até 08/12/2026 12:30');
    expect(mail?.html.startsWith('<!DOCTYPE html>')).toBe(true);
    // Job com segredo é apagado do Redis assim que termina (AUTH-024).
    const settle = Date.now() + 5000;
    while ((await queue.getCompletedCount()) > 0 && Date.now() < settle) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(await queue.getJobCounts('completed', 'failed', 'waiting')).toEqual({
      completed: 0,
      failed: 0,
      waiting: 0,
    });
  });

  it('dados inválidos falham na hora de enfileirar (erro de programação)', async () => {
    await expect(
      sendMail('user-invited', 'x@agencia.test', { ...INVITE, acceptUrl: 'nao-e-url' }),
    ).rejects.toThrow();
    expect(await getQueue(QueueName.Mail).getWaitingCount()).toBe(0);
  });

  it('branding salvo em Configurações vence o .env; cor inválida cai no padrão', async () => {
    expect(await getAgencyBranding()).toEqual({
      name: 'Recjota',
      primaryColor: '#4F46E5',
      supportEmail: null,
    });
    await getDb()
      .insert(settings)
      .values([
        { key: AGENCY_SETTING_KEYS.name, value: 'Agência Sol', clientId: null },
        { key: AGENCY_SETTING_KEYS.primaryColor, value: '#FF6600', clientId: null },
        { key: AGENCY_SETTING_KEYS.supportEmail, value: 'ajuda@sol.test', clientId: null },
      ]);
    // Gravação direta no banco: apaga o cache como o caso de uso faz ao salvar.
    await invalidateAgencySettingsCache();
    await deliverMail({ template: 'user-invited', to: ['a@b.test'], data: INVITE });
    const [mail] = sentMail();
    expect(mail?.subject).toBe('Convite para o Agência Sol');
    expect(mail?.html).toContain('#FF6600');
    expect(mail?.html).toContain('mailto:ajuda@sol.test');

    await getDb().update(settings).set({ value: 'vermelho' });
    await invalidateAgencySettingsCache();
    expect((await getAgencyBranding()).primaryColor).toBe('#4F46E5');
  });

  it('template desconhecido falha sem nova tentativa', async () => {
    await expect(
      deliverMail({ template: 'nao-existe', to: ['a@b.test'], data: {} }),
    ).rejects.toThrow(/Template de e-mail desconhecido/);
  });
});

describe('o worker descarta o e-mail de cliente excluído (revisão E5, LGPD-RESTO-NA-FILA)', () => {
  const silent = createLogger({ component: 'teste' });
  const published = (client: { ulid: string; name: string }) => ({
    template: 'post-published',
    to: ['gestora@agencia.test'],
    data: {
      clientName: client.name,
      account: '@loja',
      scheduledAt: null,
      timezone: 'America/Sao_Paulo',
      permalink: null,
      postUrl: 'http://localhost:3000/painel',
    },
    clientUlid: client.ulid,
  });

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    clearSentMail();
  });

  afterEach(async () => {
    await handle?.stop();
    handle = undefined;
    vi.restoreAllMocks();
  });

  it('e-mail falho de cliente excluído que escapou da limpeza (Redis fora na hora): o "Tentar de novo" não manda nada e reduz o job ao template e ao marcador; os e-mails de cliente que existe, inclusive arquivado, continuam saindo', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const archived = await createClient({ name: 'Cliente Arquivado' });
    const [aboutErased, aboutKept, aboutArchived] = await createFailedJobs(
      [erased, kept, archived].map((client) => ({
        name: JobName.SendMail,
        payload: published(client),
        message: 'SMTP fora do ar',
      })),
    );
    // A limpeza da exclusão não alcança a fila mail (Redis fora nessa hora): o falho fica.
    vi.spyOn(getQueue(QueueName.Mail), 'getJobs').mockRejectedValueOnce(
      new Error('Connection is closed.'),
    );
    await eraseClient(erased.id, { causerId: owner.id, logger: silent });
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, archived.id));
    expect((await getQueue(QueueName.Mail).getFailed(0, -1)).map((job) => job.id).sort()).toEqual(
      [aboutErased?.id, aboutKept?.id, aboutArchived?.id].sort(),
    );

    const ctx = await contextFor(owner);
    for (const job of [aboutErased, aboutKept, aboutArchived]) {
      await retryFailedJob(ctx, { ref: `${QueueName.Mail}:${job?.id}` });
    }
    handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Mail] });
    await vi.waitFor(
      async () => {
        expect(await getQueue(QueueName.Mail).getCompletedCount()).toBe(3);
      },
      { timeout: 10_000, interval: 50 },
    );
    expect(
      sentMail()
        .map((mail) => mail.subject)
        .sort(),
    ).toEqual(['Post publicado — Cliente Arquivado', 'Post publicado — Cliente Que Fica']);
    const discarded = await getQueue(QueueName.Mail).getJob(String(aboutErased?.id));
    expect(discarded?.returnvalue).toEqual({ sent: 0, skipped: 'gone' });
    expect(discarded?.data).toEqual({
      discarded: true,
      template: 'post-published',
      clientUlid: erased.ulid,
    });
  });

  it('e-mail em andamento na hora da exclusão (a limpeza não alcança o job travado): descartado sem envio e sem erro, com log só de ids, e o job reduzido ao template e ao marcador — também o registro falho, se a gravação do resultado falhar depois, e o "Tentar de novo" nele só o descarta outra vez, sem envio', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient({ name: 'Cliente Sonda Sai' });
    await getQueue(QueueName.Mail).add(JobName.SendMail, published(client));
    const active = await takeActiveJob(QueueName.Mail);
    const jobId = String(active.job.id);
    const stored = async () => (await getQueue(QueueName.Mail).getJob(jobId))?.data;
    const capture = captureLogger();
    try {
      await eraseClient(client.id, { causerId: owner.id, logger: silent });
      expect(JSON.stringify(await stored())).toContain('Cliente Sonda Sai');

      const data = parseJobPayload(JobName.SendMail, active.job.data);
      expect(await processSendMail(data, { job: active.job, logger: capture.logger })).toEqual({
        sent: 0,
        skipped: 'gone',
      });
      const ids = { discarded: true, template: 'post-published', clientUlid: client.ulid };
      expect(await stored()).toEqual(ids);
      await active.fail('trava perdida');
      expect((await getQueue(QueueName.Mail).getFailed(0, -1)).map((job) => job.data)).toEqual([
        ids,
      ]);
    } finally {
      await active.close();
    }
    expect(sentMail()).toEqual([]);
    expect(
      capture.withMessage('E-mail descartado: o cliente citado não existe mais'),
    ).toMatchObject([{ template: 'post-published', client_ulid: client.ulid }]);
    expect(capture.text()).not.toMatch(/Cliente Sonda Sai|gestora@agencia\.test/);

    // "Tentar de novo" no falho já reduzido (a forma `{ discarded, template, clientUlid }` do
    // schema do send-mail): o worker o aceita e só o descarta outra vez; nada é enviado.
    await retryFailedJob(await contextFor(owner), { ref: `${QueueName.Mail}:${jobId}` });
    handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Mail] });
    await vi.waitFor(
      async () => {
        expect(await getQueue(QueueName.Mail).getJobState(jobId)).toBe('completed');
      },
      { timeout: 10_000, interval: 50 },
    );
    const done = await getQueue(QueueName.Mail).getJob(jobId);
    expect(done?.returnvalue).toEqual({ sent: 0, skipped: 'gone' });
    expect(done?.data).toEqual({
      discarded: true,
      template: 'post-published',
      clientUlid: client.ulid,
    });
    expect(sentMail()).toEqual([]);
  });
});
