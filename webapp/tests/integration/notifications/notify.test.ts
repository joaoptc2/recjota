import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { NotificationType, notifications, posts, reports, users } from '@/server/db/schema';
import { getQueue, getRedis, QueueName, whenRedisReady } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { getAgencyBranding } from '@/server/mail/branding';
import { sentMail } from '@/server/mail/transport';
import { approversOf, decisionTeamOf } from '@/server/modules/approvals/records';
import {
  notifyCloudConnectionExpired,
  notifySocialAccountExpired,
} from '@/server/modules/notifications/integrations';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import {
  notifyPostPublished,
  notifyPostPublishFailed,
  notifyPostRescheduledByQuota,
} from '@/server/modules/notifications/publishing';
import {
  activeOwners,
  publishingManagers,
  publishingManagersAndAuthor,
  reportRecipients,
} from '@/server/modules/notifications/recipients';
import {
  notifyMonthlyReportReady,
  reportFilename,
  reportPeriodLabel,
} from '@/server/modules/notifications/reports';
import {
  deliverSystemAlert,
  expiringTokensAlert,
  failedJobsAlert,
  notifySystemAlert,
  releaseSystemAlertCooldown,
  systemAlertCooldownKey,
  workerStoppedAlert,
} from '@/server/modules/notifications/system';
import { inviteUser } from '@/server/modules/users/actions/invite-user';
import { CloudProvider, PublishStage, RoleName, UserType } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createCloudConnection,
  createPost,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Os avisos que o passo D3 deixou prontos para as Fases C e D: quem recebe
 * (regras do `PublishingRecipients`, `ReportRecipients` e dos owners do
 * `SystemHealthcheck`), a linha em `notifications` de cada um (forma do
 * Laravel) e o e-mail montado como o worker monta — mais o enfileiramento
 * na fila `mail` depois do commit e o cliente arquivado no meio.
 */

async function rowsOf(userId: number) {
  return getDb()
    .select({ type: notifications.type, data: notifications.data })
    .from(notifications)
    .where(eq(notifications.notifiableId, userId))
    .orderBy(asc(notifications.createdAt));
}

async function scenario() {
  const client = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
  const gestor = await createUser({ role: RoleName.Gestor, name: 'Gabriel', clients: [client] });
  const criador = await createUser({ role: RoleName.Criador, name: 'Carla', clients: [client] });
  const owner = await createUser({ role: RoleName.Owner, name: 'Ana Owner' });
  const admin = await createUser({ role: RoleName.Admin, name: 'Alice Admin' });
  const account = await createSocialAccount({ clientId: client.id, username: 'acmecafe' });
  return { client, gestor, criador, owner, admin, account };
}

describe('avisos do motor de publicação (APROVACAO-162 a APROVACAO-170)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('"Post publicado": gestores do cliente e o autor, linha em notifications e e-mail (APROVACAO-162 a 164)', async () => {
    const s = await scenario();
    const post = await createPost({
      clientId: s.client.id,
      state: 'published',
      socialAccountId: s.account.id,
      createdBy: s.criador.id,
      scheduledAt: new Date('2026-03-15T21:00:00.000Z'),
      publishedAt: new Date('2026-03-15T21:01:30.500Z'),
      externalPermalink: 'https://www.instagram.com/p/ABC/',
    });
    const outbox = new MailOutbox();
    expect(await notifyPostPublished(getDb(), outbox, { postId: post.id })).toBe(2);
    expect(outbox.recipients()).toEqual([s.gestor.email, s.criador.email]);
    expect(await rowsOf(s.gestor.id)).toEqual([
      {
        type: NotificationType.PostPublished,
        data: {
          tipo: 'post_publicado',
          post_id: post.id,
          post_ulid: post.ulid,
          cliente: 'Acme Café',
          conta: '@acmecafe',
          permalink: 'https://www.instagram.com/p/ABC/',
          publicado_em: '2026-03-15T21:01:30+00:00',
        },
      },
    ]);
    expect(await rowsOf(s.owner.id)).toEqual([]);
    await outbox.flush();
    const [mail] = mailsTo(s.criador.email);
    expect(mail?.subject).toBe('Post publicado — Acme Café');
    expect(mail?.text).toContain('agendado para 15/03/2026 18:00 já está no ar.');
    expect(mail?.text).toContain(`${getEnv().APP_URL}/painel/posts/${post.ulid}`);
  });

  it('sem gestor (ou com o cliente arquivado), owners e admins ativos recebem; o nome do cliente fica no e-mail (managersForClient, APROVACAO-321)', async () => {
    const client = await createClient({ name: 'Bonsai Studio', deletedAt: new Date() });
    const owner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });
    await createUser({ role: RoleName.Owner, isActive: false });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const post = await createPost({ clientId: client.id, state: 'failed', createdBy: null });
    const outbox = new MailOutbox();
    expect(
      await notifyPostPublishFailed(getDb(), outbox, {
        postId: post.id,
        reason: 'Token da conta expirado. Reconecte a conta.',
        stage: PublishStage.Container,
      }),
    ).toBe(2);
    expect(outbox.recipients().sort()).toEqual([owner.email, admin.email].sort());
    expect(outbox.recipients()).not.toContain(gestor.email);
    const [row] = await rowsOf(owner.id);
    expect(row).toEqual({
      type: NotificationType.PostPublishFailed,
      data: {
        tipo: 'post_falhou',
        post_id: post.id,
        post_ulid: post.ulid,
        cliente: 'Bonsai Studio',
        conta: null,
        etapa: 'container',
        motivo: 'Token da conta expirado. Reconecte a conta.',
        tentativas: 3,
      },
    });
    // A falha também vai para o aparelho (Web Push) de quem recebe o e-mail.
    expect(
      outbox
        .pushMessages()
        .map((item) => item.userId)
        .sort(),
    ).toEqual([owner.id, admin.id].sort());
    expect(outbox.pushMessages()[0]?.message.url).toBe(`/painel/posts/${post.ulid}`);
    await outbox.flush();
    const [mail] = mailsTo(owner.email);
    expect(mail?.subject).toBe('Post não publicado — Bonsai Studio');
    expect(mail?.text).toContain('na conta conta falhou na etapa Criação do container');
    expect(mail?.text).toContain(`Abrir o post: ${getEnv().APP_URL}/painel/posts/${post.ulid}`);
  });

  it('"Post adiado por limite": só os gestores, sem o autor; datas antes e agora (APROVACAO-168 a 170)', async () => {
    const s = await scenario();
    const post = await createPost({
      clientId: s.client.id,
      state: 'scheduled',
      socialAccountId: s.account.id,
      createdBy: s.criador.id,
      scheduledAt: new Date('2026-03-16T13:00:00.000Z'),
    });
    const outbox = new MailOutbox();
    await notifyPostRescheduledByQuota(getDb(), outbox, {
      postId: post.id,
      previousScheduledAt: new Date('2026-03-15T21:00:00.000Z'),
      quotaTotal: 50,
    });
    expect(outbox.recipients()).toEqual([s.gestor.email]);
    expect((await rowsOf(s.gestor.id))[0]?.data).toMatchObject({
      tipo: 'post_adiado_por_cota',
      agendado_antes: '2026-03-15T21:00:00+00:00',
      agendado_agora: '2026-03-16T13:00:00+00:00',
      limite: 50,
      conta: '@acmecafe',
    });
    await outbox.flush();
    expect(mailsTo(s.gestor.email)[0]?.text).toContain(
      'O post que sairia em 15/03/2026 18:00 foi reagendado automaticamente para 16/03/2026 10:00',
    );
    expect(mailsTo(s.gestor.email)[0]?.text).toContain(
      `Ver o post: ${getEnv().APP_URL}/painel/posts/${post.ulid}`,
    );
  });

  it('a linha em notifications é gravada na transação e o e-mail só entra na fila no flush, um job por destinatário (APROVACAO-149, APROVACAO-151)', async () => {
    const s = await scenario();
    const post = await createPost({
      clientId: s.client.id,
      state: 'published',
      createdBy: s.criador.id,
    });
    const outbox = new MailOutbox();
    // Sem a entrega imediata: a fila de verdade.
    const { setMailDispatcher } = await import('@/server/mail/send');
    setMailDispatcher(null);
    await getDb().transaction((tx) => notifyPostPublished(tx, outbox, { postId: post.id }));
    const queue = getQueue(QueueName.Mail);
    expect(await queue.getWaitingCount()).toBe(0);
    await outbox.flush();
    const jobs = await queue.getJobs(['waiting', 'delayed']);
    expect(jobs.map((job) => [job.name, job.data.template, job.data.to]).sort()).toEqual(
      [
        ['send-mail', 'post-published', [s.criador.email]],
        ['send-mail', 'post-published', [s.gestor.email]],
      ].sort(),
    );
    expect(sentMail()).toEqual([]);
  });
});

describe('avisos de integração (APROVACAO-171 a APROVACAO-176)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('"Reconecte o Instagram": gestores do cliente, registro com client_ulid e o motivo (APROVACAO-171 a 173)', async () => {
    const s = await scenario();
    const outbox = new MailOutbox();
    await notifySocialAccountExpired(getDb(), outbox, {
      socialAccountId: s.account.id,
      reason: 'O Instagram não reconhece mais o acesso desta conta.',
    });
    expect(outbox.recipients()).toEqual([s.gestor.email]);
    expect((await rowsOf(s.gestor.id))[0]).toEqual({
      type: NotificationType.SocialAccountExpired,
      data: {
        tipo: 'conta_social_expirada',
        social_account_id: s.account.id,
        conta: '@acmecafe',
        plataforma: 'instagram',
        cliente: 'Acme Café',
        client_ulid: s.client.ulid,
        motivo: 'O Instagram não reconhece mais o acesso desta conta.',
      },
    });
    await outbox.flush();
    const [mail] = mailsTo(s.gestor.email);
    expect(mail?.subject).toBe('Reconecte o Instagram de Acme Café');
    expect(mail?.text).toContain(`${getEnv().APP_URL}/painel/clientes/${s.client.ulid}`);
  });

  it('cliente arquivado não derruba o aviso do Instagram (no Laravel quebrava): owners/admins, nome mantido, botão para o painel (APROVACAO-321)', async () => {
    const client = await createClient({ name: 'Arquivado', deletedAt: new Date() });
    const owner = await createUser({ role: RoleName.Owner });
    const account = await createSocialAccount({ clientId: client.id, username: 'arq' });
    const outbox = new MailOutbox();
    await notifySocialAccountExpired(getDb(), outbox, {
      socialAccountId: account.id,
      reason: 'Revogado.',
    });
    await outbox.flush();
    const [mail] = mailsTo(owner.email);
    expect(mail?.subject).toBe('Reconecte o Instagram de Arquivado');
    expect(mail?.text).toContain(`Reconectar agora: ${getEnv().APP_URL}/painel\n`);
  });

  it('"Reconecte a nuvem": rótulo da conexão, motivo padrão sem last_error, "um cliente" com o cliente arquivado (APROVACAO-174 a 176)', async () => {
    const s = await scenario();
    const connection = await createCloudConnection({
      clientId: s.client.id,
      provider: CloudProvider.GoogleDrive,
      accountEmail: 'midia@acme.test',
      lastError: null,
    });
    const outbox = new MailOutbox();
    await notifyCloudConnectionExpired(getDb(), outbox, { cloudConnectionId: connection.id });
    expect(outbox.recipients()).toEqual([s.gestor.email]);
    expect((await rowsOf(s.gestor.id))[0]?.data).toEqual({
      tipo: 'conexao_nuvem_expirada',
      cloud_connection_id: connection.id,
      provedor: 'google_drive',
      conta: 'midia@acme.test',
      cliente: 'Acme Café',
      client_ulid: s.client.ulid,
      motivo: null,
    });
    await outbox.flush();
    const [mail] = mailsTo(s.gestor.email);
    expect(mail?.subject).toBe('Reconecte o Google Drive de Acme Café');
    expect(mail?.text).toContain('O provedor não reconhece mais o acesso desta conexão.');
    expect(mail?.text).toContain(
      `Reconectar agora: ${getEnv().APP_URL}/painel/clientes/${s.client.ulid}`,
    );

    const archived = await createClient({ name: 'Arquivado', deletedAt: new Date() });
    const lost = await createCloudConnection({
      clientId: archived.id,
      provider: CloudProvider.OneDrive,
      accountEmail: null,
      accountName: null,
      lastError: 'Autorização revogada.',
    });
    const second = new MailOutbox();
    await notifyCloudConnectionExpired(getDb(), second, { cloudConnectionId: lost.id });
    expect(second.recipients().sort()).toEqual([s.owner.email, s.admin.email].sort());
    await second.flush();
    const [archivedMail] = mailsTo(s.owner.email);
    expect(archivedMail?.subject).toBe('Reconecte o OneDrive de um cliente');
    expect(archivedMail?.text).toContain('A conexão com a conta OneDrive perdeu o acesso.');
    expect(archivedMail?.text).toContain(`Reconectar agora: ${getEnv().APP_URL}/painel\n`);
  });
});

describe('relatório do mês e alerta do sistema (APROVACAO-177 a APROVACAO-182)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('"Relatório do mês": aprovadores do portal e gestores, cada um com o seu caminho, PDF anexado se existir (APROVACAO-177 a 179)', async () => {
    const s = await scenario();
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [s.client] });
    await createUser({ role: RoleName.ClientViewer, clients: [s.client] });
    await createUser({ role: RoleName.ClientAdmin, clients: [s.client], isActive: false });
    const relative = `clients/${s.client.id}/relatorios/relatorio-teste-${Date.now()}.pdf`;
    const absolute = path.join(getEnv().STORAGE_PATH, relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, '%PDF-1.4 teste');
    const [report] = await getDb()
      .insert(reports)
      .values({
        clientId: s.client.id,
        periodStart: '2026-09-01',
        periodEnd: '2026-09-30',
        path: relative,
        generatedAt: new Date(),
      })
      .returning();
    if (report === undefined) throw new Error('sem relatório');
    try {
      const outbox = new MailOutbox();
      expect(await notifyMonthlyReportReady(getDb(), outbox, { reportId: report.id })).toBe(2);
      expect(outbox.recipients().sort()).toEqual([approver.email, s.gestor.email].sort());
      expect((await rowsOf(approver.id))[0]).toEqual({
        type: NotificationType.MonthlyReportReady,
        data: {
          tipo: 'relatorio_mensal',
          report_ulid: report.ulid,
          cliente: 'Acme Café',
          client_ulid: s.client.ulid,
          periodo: 'Setembro/2026',
        },
      });
      await outbox.flush();
      const [portalMail] = mailsTo(approver.email);
      expect(portalMail?.subject).toBe('Relatório de Setembro/2026 — Acme Café');
      expect(portalMail?.text).toContain(`${getEnv().APP_URL}/portal/relatorios`);
      expect(portalMail?.attachments).toEqual([
        {
          filename: 'relatorio-2026-09-acme-cafe.pdf',
          path: absolute,
          contentType: 'application/pdf',
        },
      ]);
      const [agencyMail] = mailsTo(s.gestor.email);
      expect(agencyMail?.text).toContain(
        `${getEnv().APP_URL}/painel/relatorios?cliente=${s.client.ulid}`,
      );

      // O PDF apagado entre o enfileiramento e a entrega: o e-mail sai sem o anexo.
      const again = new MailOutbox();
      await notifyMonthlyReportReady(getDb(), again, { reportId: report.id });
      await rm(absolute);
      await again.flush();
      expect(mailsTo(approver.email)[1]?.attachments).toBeUndefined();
    } finally {
      await rm(absolute, { force: true });
    }
  });

  it('relatório sem destinatário não avisa ninguém (devolve 0, quem chamou não marca sent_at)', async () => {
    const client = await createClient({ name: 'Sem ninguém' });
    const [report] = await getDb()
      .insert(reports)
      .values({
        clientId: client.id,
        periodStart: '2026-01-01',
        periodEnd: '2026-01-31',
        path: 'nao-existe.pdf',
        generatedAt: new Date(),
      })
      .returning();
    if (report === undefined) throw new Error('sem relatório');
    const outbox = new MailOutbox();
    expect(await notifyMonthlyReportReady(getDb(), outbox, { reportId: report.id })).toBe(0);
    expect(outbox.size).toBe(0);
    expect(reportPeriodLabel('2026-01-01')).toBe('Janeiro/2026');
    expect(reportFilename('2026-03-01', 'Café & Cia.')).toBe('relatorio-2026-03-cafe-cia.pdf');
    expect(reportFilename('2026-03-01', null)).toBe('relatorio-2026-03-cliente.pdf');
    // Divergência registrada (METRICAS-170): nome sem letra nem dígito daria "relatorio-2026-03-.pdf"
    // no Laravel; aqui vira "cliente", como o cliente ausente.
    expect(reportFilename('2026-03-01', '★ — ★')).toBe('relatorio-2026-03-cliente.pdf');
  });

  it('"Alerta do sistema": só owners ativos, no máximo uma vez a cada 12 h por tipo, textos da VPS e datas em ISO (APROVACAO-180 a 182)', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Ana Owner' });
    const admin = await createUser({ role: RoleName.Admin });
    await createUser({ role: RoleName.Owner, isActive: false });
    const now = new Date('2026-12-01T10:30:00.000Z');
    const stopped = workerStoppedAlert(new Date('2026-12-01T10:00:00.000Z'), now);
    expect(stopped.message).toBe(
      'O agendador não bateu entre 2026-12-01T10:00:00+00:00 e 2026-12-01T10:30:00+00:00 (UTC). Nesse intervalo, publicações, renovações de token e e-mails podem ter ficado parados.',
    );
    expect(`${stopped.title} ${stopped.message} ${stopped.action}`).not.toMatch(
      /hPanel|cron job|cron\.sh/,
    );
    expect(workerStoppedAlert(null, now).message).toContain('entre sempre e');

    const outbox = new MailOutbox();
    expect(await notifySystemAlert(getDb(), outbox, failedJobsAlert(2), now)).toEqual({
      sent: true,
      recipients: 1,
    });
    expect(outbox.recipients()).toEqual([owner.email]);
    expect(await rowsOf(admin.id)).toEqual([]);
    expect((await rowsOf(owner.id))[0]).toEqual({
      type: NotificationType.SystemAlert,
      data: {
        tipo: 'alerta_sistema',
        alerta: 'jobs_falhados',
        titulo: '2 job(s) da fila falharam',
        mensagem:
          '2 job(s) falharam na fila desde o último batimento. Publicações e e-mails podem ter sido afetados.',
        url: `${getEnv().APP_URL}/painel/configuracoes`,
      },
    });
    // O mesmo tipo de novo dentro das 12 h não sai; outro tipo sai.
    expect(await notifySystemAlert(getDb(), new MailOutbox(), failedJobsAlert(5), now)).toEqual({
      sent: false,
      reason: 'cooldown',
    });
    const tokens = expiringTokensAlert([
      { handle: '@acme', clientName: 'Acme' },
      { handle: 'Loja', clientName: null },
    ]);
    expect(tokens.message).toContain('@acme (Acme), Loja (sem cliente)');
    expect((await notifySystemAlert(getDb(), outbox, tokens, now)).sent).toBe(true);
    await outbox.flush();
    const agency = (await getAgencyBranding()).name;
    expect(mailsTo(owner.email).map((mail) => mail.subject)).toEqual([
      `[${agency}] 2 job(s) da fila falharam`,
      `[${agency}] 2 conta(s) do Instagram param de publicar em breve`,
    ]);
  });

  it('a trava de 12 h só é solta por quem a pegou (compare-and-delete); o alerta que comita mantém a trava, o que não comita a solta', async () => {
    await createUser({ role: RoleName.Owner });
    const now = new Date('2026-12-01T10:30:00.000Z');
    await whenRedisReady(getRedis());
    const key = systemAlertCooldownKey('jobs_falhados');
    await getRedis().set(key, 'de outra execução', 'EX', 60);
    expect(await releaseSystemAlertCooldown('jobs_falhados', 'desta execução')).toBe(false);
    expect(await getRedis().get(key)).toBe('de outra execução');
    expect(await releaseSystemAlertCooldown('jobs_falhados', 'de outra execução')).toBe(true);
    expect(await getRedis().get(key)).toBeNull();

    // Comitou: a trava fica, com um valor único (o agora em ISO e um sufixo).
    const outbox = new MailOutbox();
    expect(await deliverSystemAlert(outbox, failedJobsAlert(1), now)).toEqual({
      sent: true,
      recipients: 1,
    });
    expect(await getRedis().get(key)).toMatch(/^2026-12-01T10:30:00\+00:00 [0-9a-f-]{36}$/);
    expect(outbox.size).toBe(1);

    // Não comitou (a linha em notifications é recusada): nada gravado e a trava solta.
    await getRedis().del(key);
    await getDb().execute(
      sql.raw(`
        create or replace function zz_recusa_alerta() returns trigger as $$
        begin raise exception 'gravação recusada'; end $$ language plpgsql;
        create trigger zz_recusa_alerta before insert on notifications
          for each row execute function zz_recusa_alerta();
      `),
    );
    try {
      await expect(deliverSystemAlert(new MailOutbox(), failedJobsAlert(1), now)).rejects.toThrow();
    } finally {
      await getDb().execute(
        sql.raw(
          'drop trigger if exists zz_recusa_alerta on notifications; drop function if exists zz_recusa_alerta();',
        ),
      );
    }
    expect(await getRedis().get(key)).toBeNull();
  });

  it('sem owner ativo: nenhum aviso e o tipo NÃO fica travado — o owner criado depois recebe no batimento seguinte (divergência, APROVACAO-335)', async () => {
    await createUser({ role: RoleName.Admin });
    const now = new Date('2026-12-01T10:30:00.000Z');
    const result = await notifySystemAlert(
      getDb(),
      new MailOutbox(),
      workerStoppedAlert(null, now),
    );
    expect(result).toEqual({ sent: false, reason: 'no_owner' });
    await whenRedisReady(getRedis());
    expect(await getRedis().get(systemAlertCooldownKey('cron_parado'))).toBeNull();

    const owner = await createUser({ role: RoleName.Owner });
    const outbox = new MailOutbox();
    expect(await notifySystemAlert(getDb(), outbox, workerStoppedAlert(null, now))).toEqual({
      sent: true,
      recipients: 1,
    });
    expect(outbox.recipients()).toEqual([owner.email]);
    const ttl = await getRedis().ttl(systemAlertCooldownKey('cron_parado'));
    expect(ttl).toBeGreaterThan(12 * 3600 - 60);
    expect(ttl).toBeLessThanOrEqual(12 * 3600);
  });
});

describe('convite: só e-mail, sem linha em notifications (APROVACAO-149, APROVACAO-183)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('o convite manda o e-mail com os textos do Laravel e não grava em notifications', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Ana Owner' });
    await inviteUser(await contextFor(owner), {
      name: 'Nova Pessoa',
      email: 'nova@agencia.test',
      role: RoleName.Gestor,
    });
    const [mail] = mailsTo('nova@agencia.test');
    expect(mail?.subject).toMatch(/^Convite para o /);
    expect(mail?.text).toContain('Ana Owner convidou você para entrar como Gestor de contas.');
    expect(mail?.text).toContain('Aceitar o convite: ');
    expect(mail?.text).toContain('/convite/');
    expect(mail?.text).toContain('O link é pessoal e vale até');
    expect(mail?.text).toContain(
      'Se você não esperava este convite, ignore este e-mail: nada acontece sem o aceite.',
    );
    expect(await getDb().select().from(notifications)).toEqual([]);
    expect(UserType.Agency).toBe('agency');
  });
});

describe('destinatários sem os usuários excluídos (RECIPIENTS-SOFTDELETE)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('excluído com is_active ainda verdadeiro (dado importado) fica fora de gestores, autor, relatório, owners, aprovadores e equipe da decisão', async () => {
    const client = await createClient({ name: 'Acme Café' });
    const deletedAt = new Date();
    const goneGestor = await createUser({ role: RoleName.Gestor, clients: [client], deletedAt });
    const goneCriador = await createUser({ role: RoleName.Criador, clients: [client], deletedAt });
    const goneApprover = await createUser({
      role: RoleName.ClientAdmin,
      clients: [client],
      deletedAt,
    });
    await createUser({ role: RoleName.Owner, name: 'Zé Excluído', deletedAt });
    const owner = await createUser({ role: RoleName.Owner, name: 'Ana Owner' });
    const db = getDb();
    for (const person of [goneGestor, goneCriador, goneApprover]) {
      expect(person.isActive).toBe(true);
    }

    // Sem gestor vivo, a reserva (owners e admins) — sem o owner excluído.
    expect((await publishingManagers(db, client.id)).map((person) => person.id)).toEqual([
      owner.id,
    ]);
    expect(
      (await publishingManagersAndAuthor(db, client.id, goneCriador.id)).map((person) => person.id),
    ).toEqual([owner.id]);
    expect(await reportRecipients(db, client.id)).toEqual([]);
    expect((await activeOwners(db)).map((person) => person.id)).toEqual([owner.id]);
    expect(await approversOf(client.id, db)).toEqual([]);
    expect(await decisionTeamOf(client.id, db)).toEqual([]);
  });
});

describe('regras de destinatário do Laravel (INSTAGRAM-191, MIDIA-213, METRICAS-074, METRICAS-271, AUTH-052, AUTH-069)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('gestores + autor: sem gestor no cliente ativo, owners e admins; o autor gestor não se repete; o autor inativo fica fora (INSTAGRAM-191)', async () => {
    const client = await createClient({ name: 'Acme Café' });
    const owner = await createUser({ role: RoleName.Owner, name: 'Ana Owner' });
    const admin = await createUser({ role: RoleName.Admin, name: 'Alice Admin' });
    const criador = await createUser({ role: RoleName.Criador, name: 'Carla', clients: [client] });
    const idle = await createUser({
      role: RoleName.Criador,
      name: 'Inês Inativa',
      clients: [client],
      isActive: false,
    });
    const db = getDb();
    const ids = (people: { id: number }[]) => people.map((person) => person.id);

    // Cliente ativo sem gestor vinculado: a reserva (owners e admins ativos).
    expect(ids(await publishingManagers(db, client.id))).toEqual([admin.id, owner.id]);
    // O autor ativo entra no fim; o inativo, não.
    expect(ids(await publishingManagersAndAuthor(db, client.id, criador.id))).toEqual([
      admin.id,
      owner.id,
      criador.id,
    ]);
    expect(ids(await publishingManagersAndAuthor(db, client.id, idle.id))).toEqual([
      admin.id,
      owner.id,
    ]);
    // Com gestor: só ele; o autor que já é gestor não aparece duas vezes.
    const gestor = await createUser({ role: RoleName.Gestor, name: 'Gabriel', clients: [client] });
    expect(ids(await publishingManagers(db, client.id))).toEqual([gestor.id]);
    expect(ids(await publishingManagersAndAuthor(db, client.id, gestor.id))).toEqual([gestor.id]);
  });

  it('nuvem: conexão da agência (sem cliente) vai a owners e admins; sem ninguém ativo, nada é enviado (MIDIA-213)', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Ana Owner' });
    const connection = await createCloudConnection({
      clientId: null,
      userId: owner.id,
      provider: CloudProvider.GoogleDrive,
      accountEmail: 'agencia@acme.test',
    });
    const outbox = new MailOutbox();
    expect(
      await notifyCloudConnectionExpired(getDb(), outbox, { cloudConnectionId: connection.id }),
    ).toBe(1);
    expect(outbox.recipients()).toEqual([owner.email]);

    await getDb().update(users).set({ isActive: false }).where(eq(users.id, owner.id));
    const empty = new MailOutbox();
    expect(
      await notifyCloudConnectionExpired(getDb(), empty, { cloudConnectionId: connection.id }),
    ).toBe(0);
    expect(empty.size).toBe(0);
    expect(await rowsOf(owner.id)).toHaveLength(1);
  });

  it('o papel do vínculo, junto com o tipo do usuário, escolhe quem recebe — não o papel global (AUTH-069, METRICAS-074, METRICAS-271)', async () => {
    const client = await createClient({ name: 'Acme Café' });
    // Owner vinculado como gestor: é gestor do cliente (motor, relatório e decisão).
    const ownerAsGestor = await createUser({
      role: RoleName.Owner,
      name: 'Otávio Owner',
      clients: [{ client, role: RoleName.Gestor }],
    });
    // Usuário da agência vinculado como client_admin (vínculo incoerente): não recebe nada.
    const agencyAsApprover = await createUser({
      role: RoleName.Gestor,
      name: 'Gustavo Incoerente',
      clients: [{ client, role: RoleName.ClientAdmin }],
    });
    // Usuário do cliente: aprovador no vínculo recebe; aprovador só no papel global, não.
    const approverByLink = await createUser({
      role: RoleName.ClientViewer,
      name: 'Vânia do Vínculo',
      clients: [{ client, role: RoleName.ClientAdmin }],
    });
    const approverByRole = await createUser({
      role: RoleName.ClientAdmin,
      name: 'Glória do Global',
      clients: [{ client, role: RoleName.ClientViewer }],
    });
    // Criador vinculado como criador: equipe da decisão, mas não relatório nem motor.
    const criador = await createUser({ role: RoleName.Criador, name: 'Carla', clients: [client] });
    const db = getDb();
    const ids = (people: { id: number }[]) => people.map((person) => person.id);

    expect(ids(await approversOf(client.id, db))).toEqual([approverByLink.id]);
    expect(ids(await publishingManagers(db, client.id))).toEqual([ownerAsGestor.id]);
    expect(ids(await reportRecipients(db, client.id))).toEqual([
      ownerAsGestor.id,
      approverByLink.id,
    ]);
    expect(ids(await decisionTeamOf(client.id, db))).toEqual([criador.id, ownerAsGestor.id]);
    for (const outsider of [agencyAsApprover.id, approverByRole.id]) {
      expect(ids(await approversOf(client.id, db))).not.toContain(outsider);
      expect(ids(await reportRecipients(db, client.id))).not.toContain(outsider);
    }
  });

  it('inativo (is_active falso) some de todas as listas: aprovadores, equipe da decisão, gestores, autor, relatório e owners (AUTH-052)', async () => {
    const client = await createClient({ name: 'Acme Café' });
    const inactive = { isActive: false } as const;
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client], ...inactive });
    const criador = await createUser({ role: RoleName.Criador, clients: [client], ...inactive });
    await createUser({ role: RoleName.ClientAdmin, clients: [client], ...inactive });
    await createUser({ role: RoleName.Owner, name: 'Zé Inativo', ...inactive });
    const owner = await createUser({ role: RoleName.Owner, name: 'Ana Owner' });
    const db = getDb();
    const ids = (people: { id: number }[]) => people.map((person) => person.id);

    expect(await approversOf(client.id, db)).toEqual([]);
    expect(await decisionTeamOf(client.id, db)).toEqual([]);
    expect(await reportRecipients(db, client.id)).toEqual([]);
    // Gestor inativo não conta como gestor: cai na reserva, sem o owner inativo.
    expect(ids(await publishingManagers(db, client.id))).toEqual([owner.id]);
    expect(ids(await publishingManagersAndAuthor(db, client.id, criador.id))).toEqual([owner.id]);
    expect(ids(await activeOwners(db))).toEqual([owner.id]);
    expect(gestor.isActive).toBe(false);
  });

  it('o conteúdo do e-mail é o do momento do aviso: o post mudar entre o enfileiramento e a entrega não muda o texto (INSTAGRAM-393)', async () => {
    const s = await scenario();
    const post = await createPost({
      clientId: s.client.id,
      state: 'published',
      socialAccountId: s.account.id,
      createdBy: s.criador.id,
      scheduledAt: new Date('2026-03-15T21:00:00.000Z'),
      publishedAt: new Date('2026-03-15T21:01:30.500Z'),
      externalPermalink: 'https://www.instagram.com/p/ABC/',
    });
    const outbox = new MailOutbox();
    await notifyPostPublished(getDb(), outbox, { postId: post.id });
    // Depois do aviso e antes da entrega: outra data e outro permalink.
    await getDb()
      .update(posts)
      .set({
        scheduledAt: new Date('2026-04-01T21:00:00.000Z'),
        externalPermalink: 'https://www.instagram.com/p/OUTRO/',
      })
      .where(eq(posts.id, post.id));
    await outbox.flush();
    const [mail] = mailsTo(s.gestor.email);
    expect(mail?.text).toContain('agendado para 15/03/2026 18:00 já está no ar.');
    expect(mail?.text).toContain('https://www.instagram.com/p/ABC/');
    expect(mail?.text).not.toContain('OUTRO');
    expect((await rowsOf(s.gestor.id))[0]?.data).toMatchObject({
      permalink: 'https://www.instagram.com/p/ABC/',
    });
  });
});
