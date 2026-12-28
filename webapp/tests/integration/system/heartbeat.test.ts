import { asc, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { NotificationType, notifications, systemHeartbeats } from '@/server/db/schema';
import {
  enqueue,
  getQueue,
  getRedis,
  JobName,
  jobDefinitions,
  QUEUE_NAMES,
  QueueName,
  whenRedisReady,
} from '@/server/jobs/queues';
import { schedulers } from '@/server/jobs/schedulers';
import { systemAlertCooldownKey } from '@/server/modules/notifications/system';
import {
  failedWindowKey,
  recordSensitiveMailFailure,
  sensitiveMailFailuresKey,
} from '@/server/modules/system/failed-jobs';
import { pendingStoppedAlertKey, runHeartbeat } from '@/server/modules/system/heartbeat';
import { ConnectionStatus, RoleName } from '@/shared/enums';
import { QUEUE_CONCURRENCY, startWorker } from '@/worker/main';
import { processors } from '@/worker/processors';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createSocialAccount, createUser } from '../../helpers/factories';
import { createFailedJobs, obliterateQueues, setFailedAt } from '../../helpers/failed-jobs';
import { captureLogger } from '../../helpers/log-capture';
import { mailsTo, useInlineMail } from '../../helpers/mail';

// O disco da máquina de teste não entra nestes casos (o alerta de disco é testado à parte).
vi.mock(
  '@/server/modules/system/disk',
  async () => (await import('../../helpers/disk')).diskModuleBelowAlert,
);

/**
 * Batimento do worker (`SystemHealthcheckAlertsTest` do Laravel; ARQUITETURA §29), com Postgres e
 * Redis reais e jobs falhos de verdade no BullMQ (prefixo exclusivo do processo de teste). O
 * agora é injetado: nada depende da data do dia.
 */

const NOW = new Date('2026-12-01T10:30:00.000Z');
const minutesBefore = (minutes: number, from = NOW) => new Date(from.getTime() - minutes * 60_000);
let log: ReturnType<typeof captureLogger>;

async function seedBeat(lastRunAt: Date | null) {
  await getDb().insert(systemHeartbeats).values({ name: 'scheduler', lastRunAt });
}

async function beatRow() {
  const [row] = await getDb()
    .select()
    .from(systemHeartbeats)
    .where(eq(systemHeartbeats.name, 'scheduler'));
  return row;
}

async function alertRows(userId: number) {
  return getDb()
    .select({ data: notifications.data })
    .from(notifications)
    .where(eq(notifications.notifiableId, userId))
    .orderBy(asc(notifications.createdAt));
}

function kindsOf(rows: Array<{ data: unknown }>) {
  return rows.map((row) => (row.data as { alerta: string }).alerta);
}

/** O banco recusa toda linha nova em `notifications` enquanto `work` roda (o alerta não sai). */
async function whileNotificationsRefused<T>(work: () => Promise<T>): Promise<T> {
  await getDb().execute(
    sql.raw(`
      create or replace function zz_recusa_alerta() returns trigger as $$
      begin raise exception 'gravação recusada'; end $$ language plpgsql;
      create trigger zz_recusa_alerta before insert on notifications
        for each row execute function zz_recusa_alerta();
    `),
  );
  try {
    return await work();
  } finally {
    await getDb().execute(
      sql.raw(
        'drop trigger if exists zz_recusa_alerta on notifications; drop function if exists zz_recusa_alerta();',
      ),
    );
  }
}

describe('batimento do worker (runHeartbeat)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues(QUEUE_NAMES);
    log = captureLogger();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('agendador "batimento" a cada 5 min, com o processador registrado', () => {
    expect(schedulers.find((entry) => entry.id === 'batimento')).toMatchObject({
      job: JobName.Heartbeat,
      pattern: '*/5 * * * *',
    });
    expect(processors[JobName.Heartbeat]).toBeTypeOf('function');
    expect(processors[JobName.CleanupLogs]).toBeTypeOf('function');
  });

  it('o worker bate assim que sobe (sem esperar o próximo disparo de 5 min), na fila própria "system", que não espera atrás da "default"; quem passa agendadores (os testes) não ganha batimento sem pedir', async () => {
    expect(jobDefinitions[JobName.Heartbeat].queue).toBe(QueueName.System);
    for (const job of [
      JobName.GenerateMediaDerivatives,
      JobName.ImportCloudFile,
      JobName.CleanupLogs,
      JobName.CleanupTempMedia,
    ]) {
      expect(jobDefinitions[job].queue).not.toBe(QueueName.System);
    }
    expect(QUEUE_CONCURRENCY.system).toBe(1);

    const quiet = await startWorker({ processors, schedulers: [], queues: [QueueName.System] });
    await quiet.stop();
    await whenRedisReady(getRedis());
    expect(await getQueue(QueueName.System).getJobCounts('waiting', 'completed')).toEqual({
      waiting: 0,
      completed: 0,
    });
    expect(await beatRow()).toBeUndefined();

    const booted = await startWorker({
      processors,
      schedulers: [],
      queues: [QueueName.System],
      bootHeartbeat: true,
    });
    try {
      await vi.waitFor(async () => expect((await beatRow())?.lastRunAt).toBeInstanceOf(Date), {
        timeout: 10_000,
        interval: 50,
      });
    } finally {
      await booted.stop();
    }
    expect((await beatRow())?.lastStatus).toBe('ok');
  });

  it('primeira execução (sem linha): grava "scheduler" sem alerta de worker parado (CLIENTES-051, CLIENTES-198)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const result = await runHeartbeat({ now: NOW, logger: log.logger });
    expect(result).toMatchObject({
      previousRunAt: null,
      workerWasStopped: false,
      failedJobs: 0,
      failedLinkMails: 0,
      expiringTokens: 0,
      status: 'ok',
      alerts: {},
    });
    const row = await beatRow();
    expect(row?.lastRunAt?.toISOString()).toBe(NOW.toISOString());
    expect(row?.lastStatus).toBe('ok');
    expect(row?.lastMessage).toBeNull();
    expect(row?.lastDurationMs).toBeGreaterThanOrEqual(0);
    expect(await alertRows(owner.id)).toEqual([]);
    expect(result.lines).toEqual(['Batimento registrado em 2026-12-01T10:30:00+00:00 (UTC).']);
  });

  it('batimento anterior parado há 45 min: o owner recebe o alerta por e-mail e na tabela notifications com /painel/configuracoes; o admin não (APROVACAO-270)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });
    await seedBeat(minutesBefore(45));
    const result = await runHeartbeat({ now: NOW, logger: log.logger });
    expect(result.workerWasStopped).toBe(true);
    expect(result.alerts.cron_parado).toBe('sent');
    expect(result.lines[0]).toBe('Agendador havia parado desde 2026-12-01T09:45:00+00:00.');
    const rows = await alertRows(owner.id);
    expect(kindsOf(rows)).toEqual(['cron_parado']);
    expect((rows[0]?.data as { url?: string } | undefined)?.url).toContain('/painel/configuracoes');
    expect(mailsTo(owner.email).map((mail) => mail.subject)).toEqual([
      expect.stringContaining('O agendador do sistema ficou parado'),
    ]);
    expect(await alertRows(admin.id)).toEqual([]);
    expect(mailsTo(admin.email)).toEqual([]);
    // O batimento de agora deixou de estar parado.
    expect((await beatRow())?.lastRunAt?.toISOString()).toBe(NOW.toISOString());
  });

  it('batimento recente (5 min) não avisa; linha sem data conta como parada desde "sempre" (APROVACAO-271)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(5));
    expect((await runHeartbeat({ now: NOW, logger: log.logger })).alerts).toEqual({});
    expect(await alertRows(owner.id)).toEqual([]);

    await getDb().update(systemHeartbeats).set({ lastRunAt: null });
    const result = await runHeartbeat({ now: NOW, logger: log.logger });
    expect(result.workerWasStopped).toBe(true);
    expect(result.lines[0]).toBe('Agendador havia parado desde sempre.');
    expect(
      (await alertRows(owner.id)).map((row) => (row.data as { mensagem: string }).mensagem),
    ).toEqual([expect.stringContaining('entre sempre e 2026-12-01T10:30:00+00:00')]);
  });

  it('o mesmo alerta não sai de novo nas 12 h (linha "já enviado"); vencida a trava, sai de novo (APROVACAO-272)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(45));
    await runHeartbeat({ now: NOW, logger: log.logger });
    const later = new Date(NOW.getTime() + 30 * 60_000);
    await getDb()
      .update(systemHeartbeats)
      .set({ lastRunAt: minutesBefore(30, later) });
    const second = await runHeartbeat({ now: later, logger: log.logger });
    expect(second.alerts.cron_parado).toBe('cooldown');
    expect(second.lines).toContain(
      'Alerta "cron_parado" já enviado nas últimas 12h; não repetido.',
    );
    expect(kindsOf(await alertRows(owner.id))).toEqual(['cron_parado']);
    await whenRedisReady(getRedis());
    const ttl = await getRedis().ttl(systemAlertCooldownKey('cron_parado'));
    expect(ttl).toBeGreaterThan(12 * 3600 - 120);

    // A trava vence (o TTL do Redis): o próximo batimento parado avisa de novo.
    await getRedis().del(systemAlertCooldownKey('cron_parado'));
    const third = new Date(later.getTime() + 13 * 3_600_000);
    await getDb()
      .update(systemHeartbeats)
      .set({ lastRunAt: minutesBefore(30, third) });
    expect((await runHeartbeat({ now: third, logger: log.logger })).alerts.cron_parado).toBe(
      'sent',
    );
    expect(kindsOf(await alertRows(owner.id))).toEqual(['cron_parado', 'cron_parado']);
  });

  it('jobs que falharam (de verdade, no BullMQ) desde o batimento anterior geram "1 job(s)"; falha anterior ao batimento não conta (APROVACAO-273)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const [recent, old] = await createFailedJobs([
      { name: JobName.CleanupTempMedia, payload: {}, message: 'Boom' },
      {
        name: JobName.SendPush,
        payload: { userId: 1, title: 't', body: 'b', url: '/painel', tag: 'x' },
      },
    ]);
    await setFailedAt(QueueName.Default, String(recent?.id), minutesBefore(2));
    await setFailedAt(QueueName.Push, String(old?.id), minutesBefore(180));
    await seedBeat(minutesBefore(10));
    const result = await runHeartbeat({ now: NOW, logger: log.logger });
    expect(result.failedJobs).toBe(1);
    expect(result.alerts.jobs_falhados).toBe('sent');
    expect(result.lines).toContain('1 job(s) falharam desde o último batimento.');
    expect(
      (await alertRows(owner.id)).map((row) => (row.data as { titulo: string }).titulo),
    ).toEqual(['1 job(s) da fila falharam']);

    // Só falhas antigas: nada (a falha de agora conta no batimento em que caiu, uma vez só).
    await getRedis().del(systemAlertCooldownKey('jobs_falhados'));
    const next = new Date(NOW.getTime() + 5 * 60_000);
    const quiet = await runHeartbeat({ now: next, logger: log.logger });
    expect(quiet.failedJobs).toBe(0);
    expect(quiet.alerts).toEqual({});
  });

  it('sem batimento anterior, conta todos os falhos existentes como novos (CLIENTES-198)', async () => {
    await createUser({ role: RoleName.Owner });
    const [job] = await createFailedJobs([{ name: JobName.CleanupTempMedia, payload: {} }]);
    await setFailedAt(QueueName.Default, String(job?.id), minutesBefore(60 * 24 * 3));
    const result = await runHeartbeat({ now: NOW, logger: log.logger });
    expect(result.workerWasStopped).toBe(false);
    expect(result.failedJobs).toBe(1);
    expect(result.alerts.jobs_falhados).toBe('sent');
  });

  it('token conectado vencendo em menos de 3 dias entra com o @ e o cliente; 5 dias e conta expirada não; vencido e ainda conectado entra (APROVACAO-274, CLIENTES-183)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient({ name: 'Padaria Central' });
    const soon = await createSocialAccount({
      clientId: client.id,
      username: 'vence_logo',
      tokenExpiresAt: new Date(NOW.getTime() + 2 * 86_400_000),
    });
    await createSocialAccount({
      clientId: client.id,
      username: 'tranquila',
      tokenExpiresAt: new Date(NOW.getTime() + 5 * 86_400_000),
    });
    await createSocialAccount({
      clientId: client.id,
      username: 'expirada',
      connectionStatus: ConnectionStatus.Expired,
      tokenExpiresAt: new Date(NOW.getTime() - 86_400_000),
    });
    await createSocialAccount({
      clientId: client.id,
      username: 'vencida_conectada',
      tokenExpiresAt: new Date(NOW.getTime() - 3_600_000),
    });
    await seedBeat(minutesBefore(5));
    const result = await runHeartbeat({ now: NOW, logger: log.logger });
    expect(result.expiringTokens).toBe(2);
    expect(result.lines).toContain('2 token(s) vencem em menos de 3 dias.');
    const [row] = await alertRows(owner.id);
    const data = row?.data as { titulo: string; mensagem: string };
    expect(data.titulo).toBe('2 conta(s) do Instagram param de publicar em breve');
    expect(data.mensagem).toContain(
      '@vencida_conectada (Padaria Central), @vence_logo (Padaria Central)',
    );
    expect(data.mensagem).not.toContain('tranquila');
    expect(data.mensagem).not.toContain('expirada (');
    // Nada de segredo: o token da conta não vai para o alerta, o e-mail nem o log.
    const token = soon.plainAccessToken ?? '';
    expect(JSON.stringify(row?.data)).not.toContain(token);
    expect(JSON.stringify(mailsTo(owner.email))).not.toContain(token);
    expect(log.text()).not.toContain(token);
  });

  it('duas execuções ao mesmo tempo (reinício do worker, duas réplicas): um alerta só, a segunda vê a primeira como anterior e o batimento fica no instante mais novo, pegue quem pegar a trava primeiro', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(45));
    const later = new Date(NOW.getTime() + 1_000);
    const results = await Promise.all([
      runHeartbeat({ now: NOW, logger: log.logger }),
      runHeartbeat({ now: later, logger: log.logger }),
    ]);
    // Asserção de faixa: qualquer uma das duas pode chegar primeiro à trava.
    expect(results.filter((result) => result.workerWasStopped)).toHaveLength(1);
    expect(kindsOf(await alertRows(owner.id))).toEqual(['cron_parado']);
    expect(mailsTo(owner.email)).toHaveLength(1);
    // Nunca anda para trás: fica o mais novo, qualquer que seja a ordem.
    expect((await beatRow())?.lastRunAt?.toISOString()).toBe(later.toISOString());
    expect(results.every((result) => result.status === 'ok')).toBe(true);
  });

  it('a execução que pega a trava por último com um agora mais velho não faz o batimento regredir nem recontar a janela de falhados', async () => {
    await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(5));
    const [job] = await createFailedJobs([{ name: JobName.CleanupTempMedia, payload: {} }]);
    await setFailedAt(QueueName.Default, String(job?.id), minutesBefore(2));
    const later = new Date(NOW.getTime() + 1_000);
    // A de agora+1s grava primeiro (conta a falha); a de agora chega depois à trava.
    const first = await runHeartbeat({ now: later, logger: log.logger });
    expect(first.failedJobs).toBe(1);
    const second = await runHeartbeat({ now: NOW, logger: log.logger });
    expect(second.workerWasStopped).toBe(false);
    expect(second.failedJobs).toBe(0);
    const row = await beatRow();
    expect(row?.lastRunAt?.toISOString()).toBe(later.toISOString());
    expect(row?.lastStatus).toBe('ok');
  });

  it('sem owner ativo: a linha "Nenhum owner ativo…" e nada travado (APROVACAO-335)', async () => {
    await createUser({ role: RoleName.Admin });
    await seedBeat(minutesBefore(45));
    const result = await runHeartbeat({ now: NOW, logger: log.logger });
    expect(result.alerts.cron_parado).toBe('no_owner');
    expect(result.lines).toContain('Nenhum owner ativo para receber o alerta.');
    await whenRedisReady(getRedis());
    expect(await getRedis().get(systemAlertCooldownKey('cron_parado'))).toBeNull();
  });

  it('a fila não responde na contagem: o batimento fica gravado, com status "erro" e o motivo curto, sem lançar; a falha daquela janela entra no batimento seguinte (a janela só avança depois de contar)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(5));
    const [job] = await createFailedJobs([{ name: JobName.CleanupTempMedia, payload: {} }]);
    await setFailedAt(QueueName.Default, String(job?.id), minutesBefore(3));
    await whenRedisReady(getRedis());
    const zcount = vi.spyOn(getRedis(), 'zcount').mockRejectedValue(new Error('Redis fora'));
    const result = await runHeartbeat({ now: NOW, logger: log.logger });
    expect(result.status).toBe('erro');
    expect(result.failedJobs).toBeNull();
    const row = await beatRow();
    expect(row?.lastRunAt?.toISOString()).toBe(NOW.toISOString());
    expect(row?.lastStatus).toBe('erro');
    expect(row?.lastMessage).toBe('Conferência incompleta: jobs falhados: Error.');
    expect(log.withMessage('Batimento: não foi possível contar os jobs falhados')).toHaveLength(1);
    expect(await alertRows(owner.id)).toEqual([]);

    // O Redis volta: o batimento seguinte conta desde o fim da última contagem que deu certo
    // (aqui, o batimento de antes da falha), não desde o batimento que não conseguiu contar.
    zcount.mockRestore();
    const next = await runHeartbeat({
      now: new Date(NOW.getTime() + 5 * 60_000),
      logger: log.logger,
    });
    expect(next.failedJobs).toBe(1);
    expect(next.alerts.jobs_falhados).toBe('sent');
    expect(next.status).toBe('ok');
    expect(kindsOf(await alertRows(owner.id))).toEqual(['jobs_falhados']);
    // E não conta de novo no seguinte.
    await getRedis().del(systemAlertCooldownKey('jobs_falhados'));
    const quiet = await runHeartbeat({
      now: new Date(NOW.getTime() + 10 * 60_000),
      logger: log.logger,
    });
    expect(quiet.failedJobs).toBe(0);
  });

  it('e-mail com link secreto (sensitive) que falha some do Redis (removeOnFail), mas entra no alerta de jobs falhados pela contagem própria, com o texto próprio (reenviar pela tela de origem, sem "Tentar de novo"), sem o link nem o destinatário', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    // A falha é gravada com o relógio de verdade (o processador real): o batimento também.
    const startedAt = new Date();
    await seedBeat(minutesBefore(5, startedAt));
    const secret = 'TokenSecretoDaRedefinicao1234567890';
    // Dados recusados na montagem do e-mail (nome vazio): a entrega falha no processador real.
    const handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Mail] });
    try {
      const job = await enqueue(
        JobName.SendMail,
        {
          template: 'password-reset',
          to: ['quem-pediu@agencia.test'],
          data: {
            name: '',
            resetUrl: `http://localhost:3000/redefinir-senha/${secret}`,
            expiresInMinutes: 60,
          },
        },
        { removeOnComplete: true, removeOnFail: true },
      );
      await vi.waitFor(
        async () => {
          await whenRedisReady(getRedis());
          expect(await getRedis().zcard(sensitiveMailFailuresKey())).toBe(1);
        },
        { timeout: 10_000, interval: 50 },
      );
      // O job falho não ficou no Redis (nem na lista de falhados).
      expect(await getQueue(QueueName.Mail).getJob(String(job.id))).toBeUndefined();
      expect(await getQueue(QueueName.Mail).getFailedCount()).toBe(0);
    } finally {
      await handle.stop();
    }
    await whenRedisReady(getRedis());
    const members = await getRedis().zrange(sensitiveMailFailuresKey(), 0, -1);
    expect(members).toEqual([expect.stringMatching(/^password-reset:\d+:\d+$/)]);
    expect(JSON.stringify(members)).not.toContain(secret);
    expect(JSON.stringify(members)).not.toContain('quem-pediu');

    const result = await runHeartbeat({ now: new Date(), logger: log.logger });
    expect(result.failedJobs).toBe(0);
    expect(result.failedLinkMails).toBe(1);
    expect(result.alerts.jobs_falhados).toBe('sent');
    expect(result.lines).toContain('1 e-mail(s) com link não saíram desde o último batimento.');
    const rows = await alertRows(owner.id);
    expect(kindsOf(rows)).toEqual(['jobs_falhados']);
    // O texto próprio: não manda "Tentar de novo" (o job não está na lista de Configurações).
    expect(rows[0]?.data).toMatchObject({
      titulo: '1 e-mail(s) com link não saíram',
      mensagem: expect.stringContaining(
        '1 e-mail(s) com link (convite, redefinição de senha ou aprovação) não saíram',
      ),
    });
    const [mail] = mailsTo(owner.email);
    expect(mail?.text).toContain('Esqueci a senha');
    expect(mail?.text).toContain('Convites pendentes');
    expect(mail?.text).not.toContain('Tentar de novo');
    expect(JSON.stringify(mailsTo(owner.email))).not.toContain(secret);
  });

  it('jobs falhos e e-mails com link no mesmo intervalo: um alerta só, com a contagem e o "o que fazer" de cada parte', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(10));
    const [job] = await createFailedJobs([{ name: JobName.CleanupTempMedia, payload: {} }]);
    await setFailedAt(QueueName.Default, String(job?.id), minutesBefore(4));
    await recordSensitiveMailFailure(
      { template: 'user-invited', jobId: '7', createdAt: minutesBefore(6).getTime() },
      minutesBefore(3),
    );
    await recordSensitiveMailFailure(
      { template: 'approval-requested', jobId: '8', createdAt: minutesBefore(6).getTime() },
      minutesBefore(2),
    );
    const result = await runHeartbeat({ now: NOW, logger: log.logger });
    expect(result).toMatchObject({ failedJobs: 1, failedLinkMails: 2, status: 'ok' });
    expect(result.alerts.jobs_falhados).toBe('sent');
    const rows = await alertRows(owner.id);
    expect(rows.map((row) => (row.data as { titulo: string }).titulo)).toEqual([
      '1 job(s) da fila falharam e 2 e-mail(s) com link não saíram',
    ]);
    const [mail] = mailsTo(owner.email);
    expect(mail?.text).toContain('Tentar de novo');
    expect(mail?.text).toContain('Esqueci a senha');
  });

  it('o banco recusa o alerta de jobs falhados (janela já guardada): a trava de 12 h é solta, a janela não avança e o batimento seguinte manda o alerta, uma vez só', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(5));
    // Primeiro batimento sem falha: guarda a janela em NOW.
    expect((await runHeartbeat({ now: NOW, logger: log.logger })).failedJobs).toBe(0);
    const [job] = await createFailedJobs([{ name: JobName.CleanupTempMedia, payload: {} }]);
    await setFailedAt(QueueName.Default, String(job?.id), new Date(NOW.getTime() + 2 * 60_000));

    const refused = await whileNotificationsRefused(() =>
      runHeartbeat({ now: new Date(NOW.getTime() + 5 * 60_000), logger: log.logger }),
    );
    expect(refused.failedJobs).toBe(1);
    expect(refused.alerts.jobs_falhados).toBe('failed');
    expect(refused.status).toBe('erro');
    expect((await beatRow())?.lastMessage).toBe(
      'Conferência incompleta: alerta jobs_falhados: DrizzleQueryError.',
    );
    expect(await alertRows(owner.id)).toEqual([]);
    await whenRedisReady(getRedis());
    expect(await getRedis().get(systemAlertCooldownKey('jobs_falhados'))).toBeNull();
    expect(Number(await getRedis().zscore(failedWindowKey(), 'fim'))).toBe(NOW.getTime());

    const next = await runHeartbeat({
      now: new Date(NOW.getTime() + 10 * 60_000),
      logger: log.logger,
    });
    expect(next.failedJobs).toBe(1);
    expect(next.alerts.jobs_falhados).toBe('sent');
    expect(next.lines).not.toContain(
      'Alerta "jobs_falhados" já enviado nas últimas 12h; não repetido.',
    );
    expect(kindsOf(await alertRows(owner.id))).toEqual(['jobs_falhados']);
    expect(mailsTo(owner.email)).toHaveLength(1);
    const quiet = await runHeartbeat({
      now: new Date(NOW.getTime() + 15 * 60_000),
      logger: log.logger,
    });
    expect(quiet.failedJobs).toBe(0);
  });

  it('dois batimentos sobrepostos com o alerta do primeiro recusado devagar: o segundo espera o primeiro (não registra "já enviado" nem avança a janela) e o terceiro manda o alerta, uma vez só', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(5));
    expect((await runHeartbeat({ now: NOW, logger: log.logger })).failedJobs).toBe(0);
    const [job] = await createFailedJobs([{ name: JobName.CleanupTempMedia, payload: {} }]);
    await setFailedAt(QueueName.Default, String(job?.id), new Date(NOW.getTime() + 2 * 60_000));
    // O banco recusa a linha do alerta depois de 1,5 s: o primeiro batimento fica com a trava de
    // 12 h na mão, sem ter comitado, enquanto o segundo começa.
    await getDb().execute(
      sql.raw(`
        create or replace function zz_recusa_devagar() returns trigger as $$
        begin perform pg_sleep(1.5); raise exception 'gravação recusada'; end $$ language plpgsql;
        create trigger zz_recusa_devagar before insert on notifications
          for each row execute function zz_recusa_devagar();
      `),
    );
    let first: Awaited<ReturnType<typeof runHeartbeat>>;
    let second: Awaited<ReturnType<typeof runHeartbeat>>;
    try {
      const firstRun = runHeartbeat({
        now: new Date(NOW.getTime() + 5 * 60_000),
        logger: log.logger,
      });
      // Encadeado, sem depender de relógio: o segundo só começa quando o primeiro já está dentro
      // do INSERT do alerta (preso no pg_sleep do gatilho). A espera exclui a própria conexão e a
      // própria consulta, que também contém o padrão e estaria "ativa" enquanto roda.
      for (let i = 0; i < 400; i++) {
        const busy = await getDb().execute(
          sql`select 1 from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state = 'active' and query ilike '%insert into "notifications"%' and query not ilike '%pg_stat_activity%'`,
        );
        if (busy.rows.length > 0) break;
        await new Promise((resolve) => setImmediate(resolve));
      }
      const secondRun = runHeartbeat({
        now: new Date(NOW.getTime() + 5 * 60_000 + 6_000),
        logger: log.logger,
      });
      [first, second] = await Promise.all([firstRun, secondRun]);
    } finally {
      await getDb().execute(
        sql.raw(
          'drop trigger if exists zz_recusa_devagar on notifications; drop function if exists zz_recusa_devagar();',
        ),
      );
    }
    expect(first.alerts.jobs_falhados).toBe('failed');
    // O segundo não viu a trava de 12 h do primeiro (que ainda podia falhar): esperou e contou.
    expect(second.alerts.jobs_falhados).not.toBe('cooldown');
    expect(second.lines).not.toContain(
      'Alerta "jobs_falhados" já enviado nas últimas 12h; não repetido.',
    );
    expect(await alertRows(owner.id)).toEqual([]);

    const third = await runHeartbeat({
      now: new Date(NOW.getTime() + 10 * 60_000),
      logger: log.logger,
    });
    expect(third.failedJobs).toBe(1);
    expect(third.alerts.jobs_falhados).toBe('sent');
    expect(kindsOf(await alertRows(owner.id))).toEqual(['jobs_falhados']);
    expect(mailsTo(owner.email)).toHaveLength(1);
    const quiet = await runHeartbeat({
      now: new Date(NOW.getTime() + 15 * 60_000),
      logger: log.logger,
    });
    expect(quiet.failedJobs).toBe(0);
    expect(kindsOf(await alertRows(owner.id))).toEqual(['jobs_falhados']);
  });

  it('batimento que espera além do prazo (outro preso com a trava): sai sem gravar, sem contar e sem avançar a janela, com uma linha curta no log', async () => {
    await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(5));
    const { getPool } = await import('@/server/db/client');
    const holder = await getPool().connect();
    try {
      await holder.query('select pg_advisory_lock(hashtextextended($1, 0))', [
        'system-heartbeat:run:scheduler',
      ]);
      const outcome = await runHeartbeat({ now: NOW, logger: log.logger, lockWaitMs: 50 });
      expect(outcome.skipped).toBe(true);
      expect(outcome.failedJobs).toBeNull();
      expect(log.text()).toContain('Batimento ignorado: outro batimento ainda está em andamento.');
      // Nada gravado: o batimento continua o semeado.
      expect((await beatRow())?.lastRunAt?.toISOString()).toBe(minutesBefore(5).toISOString());
      await whenRedisReady(getRedis());
      expect(await getRedis().zscore(failedWindowKey(), 'fim')).toBeNull();
    } finally {
      await holder.query('select pg_advisory_unlock_all()');
      holder.release();
    }
  });

  it('o unlock da trava falha com a conexão viva: a conexão é descartada (o Postgres solta a trava) em vez de voltar ao pool presa; o batimento seguinte, em outra conexão, não espera nem sai "ignorado"', async () => {
    await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(5));
    const { getPool } = await import('@/server/db/client');
    const pool = getPool();
    const originalConnect = pool.connect.bind(pool);
    // Só a conexão do primeiro batimento recusa o unlock (a consulta falha, a conexão segue viva).
    const spy = vi.spyOn(pool, 'connect').mockImplementationOnce(async () => {
      const client = await originalConnect();
      const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
      (client as unknown as { query: (...args: unknown[]) => Promise<unknown> }).query = (
        ...args: unknown[]
      ) =>
        typeof args[0] === 'string' && args[0].includes('pg_advisory_unlock')
          ? Promise.reject(new Error('unlock recusado no teste'))
          : query(...args);
      return client;
    });
    const advisoryHeld = async () =>
      (
        await pool.query<{ n: number }>(
          `select count(*)::int as n from pg_locks where locktype = 'advisory' and granted`,
        )
      ).rows[0]?.n ?? 0;
    try {
      const first = await runHeartbeat({ now: NOW, logger: log.logger });
      expect(first.skipped).not.toBe(true);
      expect(log.text()).toContain(
        'Batimento: não foi possível soltar a trava (a conexão é descartada)',
      );
      // A trava sai com a conexão descartada (o fim da sessão no servidor é assíncrono).
      await vi.waitFor(async () => expect(await advisoryHeld()).toBe(0), { timeout: 5_000 });
    } finally {
      spy.mockRestore();
    }
    // Outra conexão segura a do pool ocupada: o batimento seguinte pega uma conexão nova.
    const busy = await pool.connect();
    try {
      const second = await runHeartbeat({
        now: new Date(NOW.getTime() + 5 * 60_000),
        logger: log.logger,
        lockWaitMs: 200,
      });
      expect(second.skipped).not.toBe(true);
      expect(second.failedJobs).not.toBeNull();
    } finally {
      busy.release();
    }
  });

  it('o banco recusa o alerta de jobs falhados na primeira contagem (sem janela guardada): o começo da janela fica guardado e o batimento seguinte conta a falha e manda o alerta', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(5));
    const [job] = await createFailedJobs([{ name: JobName.CleanupTempMedia, payload: {} }]);
    await setFailedAt(QueueName.Default, String(job?.id), minutesBefore(2));
    const refused = await whileNotificationsRefused(() =>
      runHeartbeat({ now: NOW, logger: log.logger }),
    );
    expect(refused.alerts.jobs_falhados).toBe('failed');
    await whenRedisReady(getRedis());
    // A janela guardada é o começo desta contagem (o batimento anterior), não o agora.
    expect(Number(await getRedis().zscore(failedWindowKey(), 'fim'))).toBe(
      minutesBefore(5).getTime(),
    );

    const next = await runHeartbeat({
      now: new Date(NOW.getTime() + 5 * 60_000),
      logger: log.logger,
    });
    expect(next.failedJobs).toBe(1);
    expect(next.alerts.jobs_falhados).toBe('sent');
    expect(kindsOf(await alertRows(owner.id))).toEqual(['jobs_falhados']);
  });

  it('o banco recusa o aviso de worker parado: a trava é solta, o intervalo fica guardado e o batimento seguinte (com o anterior recente) manda o aviso do intervalo original, uma vez só', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(45));
    const refused = await whileNotificationsRefused(() =>
      runHeartbeat({ now: NOW, logger: log.logger }),
    );
    expect(refused.workerWasStopped).toBe(true);
    expect(refused.alerts.cron_parado).toBe('failed');
    await whenRedisReady(getRedis());
    expect(await getRedis().get(systemAlertCooldownKey('cron_parado'))).toBeNull();
    expect(await getRedis().get(pendingStoppedAlertKey())).not.toBeNull();

    const next = await runHeartbeat({
      now: new Date(NOW.getTime() + 5 * 60_000),
      logger: log.logger,
    });
    expect(next.workerWasStopped).toBe(false);
    expect(next.alerts.cron_parado).toBe('sent');
    expect(next.lines[0]).toBe(
      'Aviso pendente: o agendador havia parado desde 2026-12-01T09:45:00+00:00.',
    );
    const rows = await alertRows(owner.id);
    expect(kindsOf(rows)).toEqual(['cron_parado']);
    expect(rows[0]?.data).toMatchObject({
      mensagem: expect.stringContaining(
        'entre 2026-12-01T09:45:00+00:00 e 2026-12-01T10:30:00+00:00',
      ),
    });
    expect(await getRedis().get(pendingStoppedAlertKey())).toBeNull();
    const quiet = await runHeartbeat({
      now: new Date(NOW.getTime() + 10 * 60_000),
      logger: log.logger,
    });
    expect(quiet.alerts).toEqual({});
    expect(mailsTo(owner.email)).toHaveLength(1);
  });

  it('o alerta vai como linha alerta_sistema (sem tela, como no Laravel)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await seedBeat(minutesBefore(45));
    await runHeartbeat({ now: NOW, logger: log.logger });
    const [row] = await getDb()
      .select({ type: notifications.type, data: notifications.data })
      .from(notifications)
      .where(eq(notifications.notifiableId, owner.id));
    expect(row?.type).toBe(NotificationType.SystemAlert);
    expect(row?.data).toMatchObject({ tipo: 'alerta_sistema', alerta: 'cron_parado' });
  });
});
