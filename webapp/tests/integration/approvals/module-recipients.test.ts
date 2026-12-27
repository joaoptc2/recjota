import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { getQueue, JobName, QueueName } from '@/server/jobs/queues';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { setMemberApprovalRole } from '@/server/modules/approvals/actions/people';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import {
  approvalEmailClientIds,
  approversOf,
  receivesAgencyPush,
  receivesPortalPush,
} from '@/server/modules/approvals/records';
import { remindPendingApprovals } from '@/server/modules/approvals/reminders';
import { AppModule, ApprovalRole, ApprovalStatus, RoleName } from '@/shared/enums';
import {
  approvalScenario,
  linksOf,
  notificationsOf,
  readyPost,
  tokenOf,
} from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { createApprovalGuest } from '../../helpers/fase5';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { subscribeDevice, useVapidKeys } from '../../helpers/push';

/**
 * Destinatários por módulo na aprovação (ESPEC-FASE-5, A.5, A.6 item 5 e P-D14; trilha A1): quem
 * decide pelo cliente mas não tem o módulo Aprovações não recebe e-mail, link, linha
 * "Aprovação pendente", push nem lembrete; quem revisa ou acompanha não recebe push nem lembrete;
 * a pessoa sem conta recebe só e-mail. Do lado da agência, o aviso da decisão vai à equipe com o
 * módulo Aprovações.
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');
const HOUR = 60 * 60 * 1000;
/** 30 h depois do envio (prazo de 48 h): dentro da janela do lembrete. */
const LATER = new Date(NOW.getTime() + 30 * HOUR);

async function pushJobs() {
  const jobs = await getQueue(QueueName.Push).getJobs(['waiting', 'delayed']);
  return jobs
    .filter((job) => job.name === JobName.SendPush)
    .map((job) => job.data as { userId: number; title: string });
}

async function world() {
  const s = await approvalScenario();
  const approver = s.approver;
  if (approver === undefined) throw new Error('cenário sem aprovador');
  const owner = await createUser({ role: RoleName.Owner });
  const ownerCtx = await contextFor(owner);
  const noModule = await createUser({
    name: 'Diretor sem Aprovações',
    email: 'diretor@clinica.test',
    role: RoleName.ClientAdmin,
    clients: [s.client],
    modules: [AppModule.Conteudo, AppModule.Relatorios],
  });
  const follower = await createUser({
    name: 'Sócia que acompanha',
    email: 'socia@clinica.test',
    role: RoleName.ClientAdmin,
    clients: [{ client: s.client, approvalRole: ApprovalRole.Follower }],
  });
  // O visualizador passa a receber e-mail (continua Revisa).
  await setMemberApprovalRole(ownerCtx, {
    clientUlid: s.client.ulid,
    userUlid: s.viewer.ulid,
    role: 'default',
    receivesEmail: 'yes',
  });
  const guest = await createApprovalGuest({
    clientId: s.client.id,
    name: 'Dra. Helena',
    email: 'helena@clinica.test',
  });
  for (const user of [approver, noModule, follower, s.viewer, s.gestor]) {
    await subscribeDevice(user);
  }
  return { ...s, approver, owner, ownerCtx, noModule, follower, guest };
}

describe('destinatários da aprovação por módulo e papel (A.5, A.6)', () => {
  useInlineMail();
  useVapidKeys();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('envio: decisor sem o módulo Aprovações não recebe e-mail, link, notificação nem push; só quem decide com conta recebe push', async () => {
    const w = await world();
    const post = await readyPost(w.client.id, w.account.id);
    const sent = await submitPostForApproval(w.ctx.gestor, { postUlid: post.ulid }, NOW);
    const recipients = sent.links.map((link) => link.recipientEmail).sort();
    expect(recipients).toEqual(
      [w.approver.email, w.follower.email, w.viewer.email, w.guest.email].sort(),
    );
    expect((await linksOf(post)).some((link) => link.recipientEmail === w.noModule.email)).toBe(
      false,
    );
    expect(mailsTo(w.noModule.email)).toEqual([]);
    expect(await notificationsOf(w.noModule.id)).toEqual([]);

    const pushes = await pushJobs();
    expect(pushes.map((push) => push.userId)).toEqual([w.approver.id]);
    expect(pushes[0]?.title).toBe('Aprovação pendente — Acme Café');
    // Quem revisa ou acompanha recebe só o e-mail do papel.
    expect(mailsTo(w.follower.email).map((mail) => mail.subject)).toEqual([
      'Para acompanhar: um post de Acme Café',
    ]);
    expect(await notificationsOf(w.follower.id)).toEqual([]);
  });

  it('lembrete: só quem decide, recebe e-mail e tem o módulo (com ou sem conta)', async () => {
    const w = await world();
    const post = await readyPost(w.client.id, w.account.id);
    await submitPostForApproval(w.ctx.gestor, { postUlid: post.ulid }, NOW);
    const result = await remindPendingApprovals({ now: LATER });
    expect(result).toEqual({ reminded: 1, notifications: 2 });
    for (const email of [w.approver.email, w.guest.email]) {
      expect(
        mailsTo(email).some((mail) => mail.subject.startsWith('Faltam poucas horas')),
        email,
      ).toBe(true);
    }
    for (const email of [w.noModule.email, w.viewer.email, w.follower.email]) {
      expect(
        mailsTo(email).some((mail) => mail.subject.startsWith('Faltam poucas horas')),
        email,
      ).toBe(false);
    }
  });

  it('as leituras por pessoa (push do portal, "você recebe um e-mail", aprovadores com conta) seguem papel e módulo', async () => {
    const w = await world();
    const db = getDb();
    expect(await receivesPortalPush(w.approver.id, db)).toBe(true);
    expect(await receivesPortalPush(w.noModule.id, db)).toBe(false);
    expect(await receivesPortalPush(w.viewer.id, db)).toBe(false);
    expect(await receivesPortalPush(w.follower.id, db)).toBe(false);

    expect((await approvalEmailClientIds(w.approver.id, db)).has(w.client.id)).toBe(true);
    expect((await approvalEmailClientIds(w.viewer.id, db)).has(w.client.id)).toBe(true);
    expect((await approvalEmailClientIds(w.noModule.id, db)).has(w.client.id)).toBe(false);

    expect((await approversOf(w.client.id, db)).map((person) => person.id)).toEqual([
      w.approver.id,
    ]);
  });

  it('decisão: o aviso à equipe vai a quem tem o módulo Aprovações; gestor sem o módulo não recebe', async () => {
    const w = await world();
    const gestorWithout = await createUser({
      name: 'Gestor sem Aprovações',
      role: RoleName.Gestor,
      clients: [w.client],
      modules: [AppModule.Clientes, AppModule.Conteudo],
    });
    await subscribeDevice(gestorWithout);
    const post = await readyPost(w.client.id, w.account.id);
    const sent = await submitPostForApproval(w.ctx.gestor, { postUlid: post.ulid });
    const link = sent.links.find((issued) => issued.recipientEmail === w.guest.email);
    if (link === undefined) throw new Error('sem link');
    await resetRedis();
    await decideByMagicLink(tokenOf(link.url), {
      postUlid: post.ulid,
      decision: ApprovalStatus.Approved,
      name: 'Dra. Helena',
    });
    const pushed = (await pushJobs()).map((push) => push.userId);
    expect(pushed).toContain(w.gestor.id);
    expect(pushed).not.toContain(gestorWithout.id);
    expect(mailsTo(gestorWithout.email).some((mail) => mail.subject.includes('aprovou'))).toBe(
      false,
    );
    // O botão "Avisos neste aparelho" continua para ele: como gestor com Calendário e posts, ele
    // recebe o aviso de falha de publicação (P-D14), não o da decisão.
    expect(await receivesAgencyPush(gestorWithout.id, getDb())).toBe(true);
  });
});
