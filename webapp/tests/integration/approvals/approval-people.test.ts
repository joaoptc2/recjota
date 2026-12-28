import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, approvalGuests, clientUser, MorphType } from '@/server/db/schema';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import {
  removeApprovalGuest,
  saveApprovalGuest,
  setMemberApprovalRole,
} from '@/server/modules/approvals/actions/people';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { MagicLinkUnavailableError } from '@/server/modules/approvals/magic-link-errors';
import {
  APPROVAL_ROLE_CHANGED_EVENT,
  approvalPeopleOf,
  collectApprovalPeopleRevocations,
  exportApprovalPeopleRows,
  reapplyApprovalPeopleRevocations,
} from '@/server/modules/approvals/people';
import { getApprovalPeopleSection } from '@/server/modules/approvals/queries';
import {
  ApprovalLinkAccess,
  ApprovalRole,
  ApprovalStatus,
  PostStatus,
  RoleName,
} from '@/shared/enums';
import { APPROVAL_ROLE_MESSAGES } from '@/shared/rules/approval-roles';
import {
  approvalScenario,
  linksOf,
  notificationsOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { createApprovalGuest } from '../../helpers/fase5';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Pessoas da aprovação com papel (ESPEC-FASE-5, trilha A1; A-D1 a A-D12, FA.4, FA.8): o padrão
 * derivado (sem nenhuma linha nova tudo fica como antes), as pessoas sem conta, a troca de papel
 * pela agência, a revogação ao rebaixar ou remover, a conta que vence o cadastro sem conta, a
 * tenancy dos casos de uso e as funções que a X1 usa (exportação e guarda de restauração).
 */

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('Esperava uma recusa, mas a chamada terminou sem erro.');
    },
    (error: unknown) => error,
  );
}

async function scenarioWithOwner() {
  const s = await approvalScenario();
  const approver = s.approver;
  if (approver === undefined) {
    throw new Error('cenário sem aprovador');
  }
  const owner = await createUser({ role: RoleName.Owner });
  return { ...s, approver, owner, ownerCtx: await contextFor(owner) };
}

async function guestsOf(clientId: number) {
  return getDb()
    .select()
    .from(approvalGuests)
    .where(eq(approvalGuests.clientId, clientId))
    .orderBy(asc(approvalGuests.id));
}

async function roleEvents() {
  return getDb()
    .select()
    .from(activityLog)
    .where(eq(activityLog.event, APPROVAL_ROLE_CHANGED_EVENT))
    .orderBy(asc(activityLog.id));
}

describe('pessoas da aprovação: padrão e envio por papel', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('sem nenhuma linha nova fica como antes: client_admin decide e recebe e-mail; client_viewer revisa sem link e sem e-mail', async () => {
    const s = await scenarioWithOwner();
    const { people, shadowed } = await approvalPeopleOf(s.client.id, getDb());
    expect(shadowed).toEqual([]);
    expect(people.find((person) => person.userId === s.approver.id)).toMatchObject({
      kind: 'member',
      role: ApprovalRole.Decider,
      chosenRole: null,
      receivesEmail: true,
      chosenReceivesEmail: null,
      hasApprovalsModule: true,
    });
    expect(people.find((person) => person.userId === s.viewer.id)).toMatchObject({
      role: ApprovalRole.Reviewer,
      receivesEmail: false,
    });
    // A agência (gestor e criador vinculados) não é pessoa da aprovação.
    expect(people.some((person) => person.userId === s.gestor.id)).toBe(false);

    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
    expect(sent.withoutApprover).toBe(false);
    expect(sent.links).toEqual([
      expect.objectContaining({ recipientEmail: s.approver.email, accessLabel: 'Decide' }),
    ]);
    expect((await linksOf(post)).map((link) => link.access)).toEqual([ApprovalLinkAccess.Decide]);
    expect(mailsTo(s.approver.email).map((mail) => mail.subject)).toEqual([
      'Aprovação pendente — Acme Café',
    ]);
    expect(mailsTo(s.viewer.email)).toEqual([]);
    expect((await notificationsOf(s.viewer.id)).length).toBe(0);
  });

  it('cada papel recebe o seu e-mail e o link com o acesso do papel; quem não recebe e-mail fica sem link', async () => {
    const s = await scenarioWithOwner();
    // O visualizador passa a receber e-mail (continua Revisa).
    await setMemberApprovalRole(s.ownerCtx, {
      clientUlid: s.client.ulid,
      userUlid: s.viewer.ulid,
      role: 'default',
      receivesEmail: 'yes',
    });
    const decider = await createApprovalGuest({
      clientId: s.client.id,
      name: 'Dra. Helena',
      email: 'helena@clinica.test',
    });
    const follower = await createApprovalGuest({
      clientId: s.client.id,
      name: 'Sócio Paulo',
      email: 'paulo@clinica.test',
      role: ApprovalRole.Follower,
    });
    const silent = await createApprovalGuest({
      clientId: s.client.id,
      name: 'Recepção',
      email: 'recepcao@clinica.test',
      role: ApprovalRole.Decider,
      receivesEmail: false,
    });

    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
    const byEmail = new Map(sent.links.map((link) => [link.recipientEmail, link.accessLabel]));
    expect(Object.fromEntries(byEmail)).toEqual({
      [s.approver.email]: 'Decide',
      [s.viewer.email]: 'Só comenta',
      [decider.email]: 'Decide',
      [follower.email]: 'Só vê',
    });
    expect(byEmail.has(silent.email)).toBe(false);
    expect(mailsTo(decider.email).map((mail) => mail.subject)).toEqual([
      'Aprovação pendente — Acme Café',
    ]);
    expect(mailsTo(s.viewer.email).map((mail) => mail.subject)).toEqual([
      'Revise um post — Acme Café',
    ]);
    expect(mailsTo(follower.email).map((mail) => mail.subject)).toEqual([
      'Para acompanhar: um post de Acme Café',
    ]);
    expect(mailsTo(silent.email)).toEqual([]);
    // Quem revisa não recebe a linha "Aprovação pendente" (só quem decide, com conta).
    expect((await notificationsOf(s.viewer.id)).length).toBe(0);
    expect((await notificationsOf(s.approver.id)).length).toBe(1);

    // A pessoa sem conta decide pelo link dela (canal do link, sem usuário).
    const link = sent.links.find((issued) => issued.recipientEmail === decider.email);
    if (link === undefined) throw new Error('sem link da Dra. Helena');
    const decided = await decideByMagicLink(tokenOf(link.url), {
      postUlid: post.ulid,
      decision: ApprovalStatus.Approved,
    });
    expect(decided.message).toBe('Aprovado. A equipe já foi avisada.');
    expect((await reloadPost(post)).status).toBe(PostStatus.Approved);
  });

  it('sem decisor que receba e-mail: "sem decisor" e o link avulso sai com o acesso escolhido', async () => {
    // Só o visualizador (Revisa, sem e-mail) e uma revisora sem conta que recebe e-mail.
    const s = await approvalScenario({ approvers: 0, client: { name: 'Clínica Lua' } });
    await createApprovalGuest({
      clientId: s.client.id,
      email: 'revisora@clinica.test',
      role: ApprovalRole.Reviewer,
    });
    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, {
      postUlid: post.ulid,
      anonymousAccess: ApprovalLinkAccess.Comment,
    });
    expect(sent.withoutApprover).toBe(true);
    expect(sent.links).toEqual([
      expect.objectContaining({
        recipientEmail: 'revisora@clinica.test',
        accessLabel: 'Só comenta',
      }),
      expect.objectContaining({ recipientEmail: null, accessLabel: 'Só comenta' }),
    ]);
    // Sem `anonymousAccess`, o avulso continua para decidir (o de antes).
    const other = await readyPost(s.client.id, s.account.id, { caption: 'Outro' });
    const again = await submitPostForApproval(s.ctx.gestor, { postUlid: other.ulid });
    expect(again.links).toEqual([
      expect.objectContaining({
        recipientEmail: 'revisora@clinica.test',
        accessLabel: 'Só comenta',
      }),
      expect.objectContaining({ recipientEmail: null, accessLabel: 'Decide' }),
    ]);
  });
});

describe('pessoas sem conta (A-D2, A-D8)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('adicionar, e-mail repetido (sem diferenciar maiúsculas) 409, e-mail de conta 409, nada gravado nos recusados', async () => {
    const s = await scenarioWithOwner();
    const added = await saveApprovalGuest(s.ownerCtx, {
      clientUlid: s.client.ulid,
      name: '  Dra. Helena  ',
      email: 'Helena@Clinica.test',
      phone: '(81) 99999-0000',
      role: ApprovalRole.Decider,
      receivesEmail: 'on',
    });
    expect(added.message).toBe(APPROVAL_ROLE_MESSAGES.guestAdded('Dra. Helena'));
    const [row] = await guestsOf(s.client.id);
    expect(row).toMatchObject({
      name: 'Dra. Helena',
      email: 'helena@clinica.test',
      phone: '81999990000',
      role: ApprovalRole.Decider,
      receivesEmail: true,
      createdBy: s.owner.id,
      removedAt: null,
    });

    const repeated = await rejection(
      saveApprovalGuest(s.ownerCtx, {
        clientUlid: s.client.ulid,
        name: 'Outra',
        email: 'HELENA@clinica.test',
        role: ApprovalRole.Reviewer,
      }),
    );
    expect(repeated).toBeInstanceOf(ConflictError);
    expect(repeated).toMatchObject({
      status: 409,
      code: 'approval_guest_email_taken',
      message: APPROVAL_ROLE_MESSAGES.guestEmailTaken,
    });

    const member = await rejection(
      saveApprovalGuest(s.ownerCtx, {
        clientUlid: s.client.ulid,
        name: 'Marcos',
        email: s.approver.email.toUpperCase(),
        role: ApprovalRole.Reviewer,
      }),
    );
    expect(member).toMatchObject({
      status: 409,
      code: 'approval_guest_email_is_member',
      message: APPROVAL_ROLE_MESSAGES.guestEmailIsMember,
    });
    expect((await guestsOf(s.client.id)).length).toBe(1);

    // Campo inválido: erro no campo, nada gravado.
    const invalid = await rejection(
      saveApprovalGuest(s.ownerCtx, {
        clientUlid: s.client.ulid,
        name: '',
        email: 'nao-e-email',
        phone: '123',
        role: 'chefe',
      }),
    );
    expect(invalid).toBeInstanceOf(ValidationError);
    expect((invalid as ValidationError).fieldErrors).toMatchObject({
      name: [APPROVAL_ROLE_MESSAGES.guestNameRequired],
      email: [APPROVAL_ROLE_MESSAGES.guestEmailInvalid],
      phone: [APPROVAL_ROLE_MESSAGES.guestPhoneInvalid],
      role: [APPROVAL_ROLE_MESSAGES.invalidRole],
    });
    expect((await guestsOf(s.client.id)).length).toBe(1);
  });

  it('o mesmo e-mail pode estar em clientes diferentes; e removida a pessoa, o e-mail volta a ser aceito', async () => {
    const s = await scenarioWithOwner();
    const other = await createClient({ name: 'Bonsai' });
    for (const client of [s.client, other]) {
      await saveApprovalGuest(s.ownerCtx, {
        clientUlid: client.ulid,
        name: 'Dra. Helena',
        email: 'helena@clinica.test',
        role: ApprovalRole.Decider,
        receivesEmail: true,
      });
    }
    const [guest] = await guestsOf(s.client.id);
    if (guest === undefined) throw new Error('sem pessoa');
    await removeApprovalGuest(s.ownerCtx, { guestUlid: guest.ulid });
    const again = await saveApprovalGuest(s.ownerCtx, {
      clientUlid: s.client.ulid,
      name: 'Dra. Helena',
      email: 'helena@clinica.test',
      role: ApprovalRole.Reviewer,
    });
    expect(again.guestUlid).not.toBe(guest.ulid);
  });

  it('editar: trocar o e-mail ou rebaixar revoga os links do e-mail de antes; subir de papel não revoga', async () => {
    const s = await scenarioWithOwner();
    const guest = await createApprovalGuest({
      clientId: s.client.id,
      name: 'Dra. Helena',
      email: 'helena@clinica.test',
    });
    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
    const link = sent.links.find((issued) => issued.recipientEmail === guest.email);
    if (link === undefined) throw new Error('sem link');

    const promoted = await saveApprovalGuest(s.ownerCtx, {
      clientUlid: s.client.ulid,
      guestUlid: guest.ulid,
      name: 'Dra. Helena Souza',
      email: guest.email,
      role: ApprovalRole.Decider,
      receivesEmail: true,
    });
    expect(promoted).toMatchObject({
      revoked: 0,
      message: APPROVAL_ROLE_MESSAGES.guestSaved('Dra. Helena Souza'),
    });

    const demoted = await saveApprovalGuest(s.ownerCtx, {
      clientUlid: s.client.ulid,
      guestUlid: guest.ulid,
      name: 'Dra. Helena Souza',
      email: guest.email,
      role: ApprovalRole.Reviewer,
      receivesEmail: true,
    });
    expect(demoted.revoked).toBe(1);
    expect(demoted.message).toBe(
      `${APPROVAL_ROLE_MESSAGES.guestSaved('Dra. Helena Souza')} ${APPROVAL_ROLE_MESSAGES.linksRevoked('Dra. Helena Souza')}`,
    );
    const refused = await rejection(
      decideByMagicLink(tokenOf(link.url), {
        postUlid: post.ulid,
        decision: ApprovalStatus.Approved,
      }),
    );
    expect(refused).toBeInstanceOf(MagicLinkUnavailableError);
    expect(refused).toMatchObject({ status: 410, reason: 'revoked' });
    expect((await reloadPost(post)).status).toBe(PostStatus.AwaitingClient);

    // Auditado (ApprovalGuest: criado pela fábrica não conta; as duas edições sim).
    const audits = await getDb()
      .select()
      .from(activityLog)
      .where(
        and(
          eq(activityLog.subjectType, MorphType.ApprovalGuest),
          eq(activityLog.subjectId, guest.id),
        ),
      );
    expect(audits.length).toBe(2);
  });

  it('remover revoga os links do e-mail no cliente (410), a linha fica com removed_at e removida de novo é 404', async () => {
    const s = await scenarioWithOwner();
    const guest = await createApprovalGuest({
      clientId: s.client.id,
      name: 'Dra. Helena',
      email: 'helena@clinica.test',
    });
    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
    const link = sent.links.find((issued) => issued.recipientEmail === guest.email);
    if (link === undefined) throw new Error('sem link');

    const removed = await removeApprovalGuest(s.ownerCtx, { guestUlid: guest.ulid });
    expect(removed).toEqual({
      message: APPROVAL_ROLE_MESSAGES.guestRemoved('Dra. Helena'),
      revoked: 1,
    });
    const [row] = await guestsOf(s.client.id);
    expect(row?.removedAt).not.toBeNull();
    expect(row?.removedBy).toBe(s.owner.id);
    expect(row?.name).toBe('Dra. Helena');
    await expect(
      decideByMagicLink(tokenOf(link.url), {
        postUlid: post.ulid,
        decision: ApprovalStatus.Approved,
      }),
    ).rejects.toMatchObject({ status: 410, reason: 'revoked' });
    const again = await rejection(removeApprovalGuest(s.ownerCtx, { guestUlid: guest.ulid }));
    expect(again).toBeInstanceOf(NotFoundError);
    expect(again).toMatchObject({ message: APPROVAL_ROLE_MESSAGES.personNotFound });
    // O próximo envio não manda nada para ela.
    const next = await readyPost(s.client.id, s.account.id, { caption: 'Depois' });
    const nextSent = await submitPostForApproval(s.ctx.gestor, { postUlid: next.ulid });
    expect(nextSent.links.some((issued) => issued.recipientEmail === guest.email)).toBe(false);
  });

  it('a conta vence a pessoa sem conta de mesmo e-mail: um link só, e a tela pede para remover o cadastro', async () => {
    const s = await scenarioWithOwner();
    const guest = await createApprovalGuest({
      clientId: s.client.id,
      name: 'Joana (cadastro antigo)',
      email: 'joana@clinica.test',
      role: ApprovalRole.Follower,
    });
    // Depois, Joana ganha conta de aprovadora no portal do cliente.
    const joana = await createUser({
      name: 'Joana',
      email: 'Joana@Clinica.test',
      role: RoleName.ClientAdmin,
      clients: [s.client],
    });
    const { people, shadowed } = await approvalPeopleOf(s.client.id, getDb());
    expect(people.filter((person) => person.email.toLowerCase() === 'joana@clinica.test')).toEqual([
      expect.objectContaining({ kind: 'member', userId: joana.id, role: ApprovalRole.Decider }),
    ]);
    expect(shadowed).toEqual([expect.objectContaining({ kind: 'guest', guestId: guest.id })]);

    const section = await getApprovalPeopleSection(s.ownerCtx, s.client.ulid);
    expect(section.shadowed.map((row) => row.ulid)).toEqual([guest.ulid]);
    expect(section.people.some((row) => row.ulid === guest.ulid)).toBe(false);

    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
    const joanaLinks = sent.links.filter(
      (link) => link.recipientEmail?.toLowerCase() === 'joana@clinica.test',
    );
    expect(joanaLinks).toEqual([expect.objectContaining({ accessLabel: 'Decide' })]);
  });
});

describe('papel da pessoa com conta (A-D3, A-D9)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('o visualizador não pode ser Decide: erro no campo, nada gravado nem auditado', async () => {
    const s = await scenarioWithOwner();
    const refused = await rejection(
      setMemberApprovalRole(s.ownerCtx, {
        clientUlid: s.client.ulid,
        userUlid: s.viewer.ulid,
        role: ApprovalRole.Decider,
        receivesEmail: 'yes',
      }),
    );
    expect(refused).toBeInstanceOf(ValidationError);
    expect((refused as ValidationError).fieldErrors).toEqual({
      role: [APPROVAL_ROLE_MESSAGES.viewerCannotDecide],
    });
    const [link] = await getDb()
      .select()
      .from(clientUser)
      .where(and(eq(clientUser.clientId, s.client.id), eq(clientUser.userId, s.viewer.id)));
    expect(link).toMatchObject({ approvalRole: null, approvalEmails: null });
    expect(await roleEvents()).toEqual([]);
  });

  it('rebaixar quem decide revoga os links (410), grava approval_role_changed e o próximo envio já sai com o papel novo', async () => {
    const s = await scenarioWithOwner();
    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
    const link = sent.links.find((issued) => issued.recipientEmail === s.approver.email);
    if (link === undefined) throw new Error('sem link');

    const result = await setMemberApprovalRole(s.ownerCtx, {
      clientUlid: s.client.ulid,
      userUlid: s.approver.ulid,
      role: ApprovalRole.Reviewer,
      receivesEmail: 'default',
    });
    expect(result.revoked).toBe(1);
    expect(result.message).toBe(
      `${APPROVAL_ROLE_MESSAGES.roleSaved('Marcos da Acme', 'Revisa', true)} ${APPROVAL_ROLE_MESSAGES.linksRevoked('Marcos da Acme')}`,
    );
    await expect(
      decideByMagicLink(tokenOf(link.url), {
        postUlid: post.ulid,
        decision: ApprovalStatus.Approved,
      }),
    ).rejects.toMatchObject({ status: 410, reason: 'revoked' });

    const [event] = await roleEvents();
    expect(event).toMatchObject({
      logName: 'ApprovalRole',
      subjectType: MorphType.User,
      subjectId: s.approver.id,
      causerId: s.owner.id,
    });
    expect(event?.properties).toMatchObject({
      client_ulid: s.client.ulid,
      user_ulid: s.approver.ulid,
      old_effective_role: ApprovalRole.Decider,
      effective_role: ApprovalRole.Reviewer,
      revoked_links: 1,
    });

    const next = await readyPost(s.client.id, s.account.id, { caption: 'Depois' });
    const nextSent = await submitPostForApproval(s.ctx.gestor, { postUlid: next.ulid });
    expect(nextSent.withoutApprover).toBe(true);
    expect(
      nextSent.links.find((issued) => issued.recipientEmail === s.approver.email)?.accessLabel,
    ).toBe('Só comenta');
  });

  it('salvar o mesmo papel não muda nada; "Padrão" volta a coluna a nulo; subir de papel não revoga', async () => {
    const s = await scenarioWithOwner();
    const same = await setMemberApprovalRole(s.ownerCtx, {
      clientUlid: s.client.ulid,
      userUlid: s.approver.ulid,
      role: 'default',
      receivesEmail: 'default',
    });
    expect(same).toEqual({
      message: APPROVAL_ROLE_MESSAGES.nothingChanged('Marcos da Acme'),
      revoked: 0,
    });
    await setMemberApprovalRole(s.ownerCtx, {
      clientUlid: s.client.ulid,
      userUlid: s.viewer.ulid,
      role: ApprovalRole.Follower,
      receivesEmail: 'no',
    });
    const up = await setMemberApprovalRole(s.ownerCtx, {
      clientUlid: s.client.ulid,
      userUlid: s.viewer.ulid,
      role: 'default',
      receivesEmail: 'default',
    });
    expect(up.revoked).toBe(0);
    const [link] = await getDb()
      .select()
      .from(clientUser)
      .where(and(eq(clientUser.clientId, s.client.id), eq(clientUser.userId, s.viewer.id)));
    expect(link).toMatchObject({ approvalRole: null, approvalEmails: null });
    expect((await roleEvents()).length).toBe(2);
  });

  it('conta desconhecida, de agência ou sem vínculo com o cliente: 404 com o que fazer', async () => {
    const s = await scenarioWithOwner();
    const outsider = await createUser({ role: RoleName.ClientAdmin, clients: [] });
    for (const userUlid of [s.gestor.ulid, outsider.ulid, '01JXXXXXXXXXXXXXXXXXXXXXXX', 'lixo']) {
      const refused = await rejection(
        setMemberApprovalRole(s.ownerCtx, {
          clientUlid: s.client.ulid,
          userUlid,
          role: ApprovalRole.Follower,
          receivesEmail: 'no',
        }),
      );
      expect(refused, userUlid).toBeInstanceOf(NotFoundError);
      expect(refused, userUlid).toMatchObject({ message: APPROVAL_ROLE_MESSAGES.personNotFound });
    }
  });
});

describe('quem configura e tenancy (A-D12, A.6)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('gestor do cliente configura; criador e o próprio cliente não; gestor de outro cliente recebe 403 pela policy', async () => {
    const s = await scenarioWithOwner();
    const other = await createClient({ name: 'Bonsai' });
    const otherGestor = await createUser({ role: RoleName.Gestor, clients: [other] });
    const otherCtx = await contextFor(otherGestor);
    const guest = await createApprovalGuest({ clientId: s.client.id, email: 'g@clinica.test' });
    const foreignGuest = await createApprovalGuest({ clientId: other.id, email: 'f@bonsai.test' });

    const allowed = await saveApprovalGuest(s.ctx.gestor, {
      clientUlid: s.client.ulid,
      name: 'Pessoa do gestor',
      email: 'pessoa@clinica.test',
      role: ApprovalRole.Reviewer,
    });
    expect(allowed.guestUlid).toHaveLength(26);

    const denied = [
      [s.ctx.criador, 'criador'],
      [s.ctx.approver, 'client_admin'],
      [otherCtx, 'gestor de outro cliente'],
    ] as const;
    for (const [ctx, label] of denied) {
      if (ctx === null) throw new Error('sem contexto');
      await expect(
        saveApprovalGuest(ctx, {
          clientUlid: s.client.ulid,
          name: 'Intrusa',
          email: `intrusa-${label.length}@x.test`,
          role: ApprovalRole.Decider,
        }),
        label,
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        setMemberApprovalRole(ctx, {
          clientUlid: s.client.ulid,
          userUlid: s.approver.ulid,
          role: ApprovalRole.Follower,
          receivesEmail: 'no',
        }),
        label,
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        removeApprovalGuest(ctx, { guestUlid: guest.ulid }),
        label,
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
    // A pessoa de outro cliente, por ULID direto: carregada sem escopo e negada pela policy (403).
    await expect(
      removeApprovalGuest(s.ctx.gestor, { guestUlid: foreignGuest.ulid }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // Editar a pessoa de outro cliente pelo formulário deste: 403 pela policy da pessoa.
    await expect(
      saveApprovalGuest(otherCtx, {
        clientUlid: other.ulid,
        guestUlid: guest.ulid,
        name: 'Troca',
        email: 'troca@x.test',
        role: ApprovalRole.Decider,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect((await guestsOf(s.client.id)).map((row) => row.removedAt)).toEqual([null, null]);
    expect((await guestsOf(other.id)).map((row) => row.removedAt)).toEqual([null]);

    // A seção da página do cliente: só quem abre o cliente; muda só quem configura.
    await expect(getApprovalPeopleSection(otherCtx, s.client.ulid)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect((await getApprovalPeopleSection(s.ctx.gestor, s.client.ulid)).canManage).toBe(true);
    expect((await getApprovalPeopleSection(s.ctx.criador, s.client.ulid)).canManage).toBe(false);
  });
});

describe('X1: exportação e guarda de restauração das pessoas da aprovação (FA.7)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('exportApprovalPeopleRows leva as contas (papel gravado e efetivo) e as sem conta, inclusive as removidas', async () => {
    const s = await scenarioWithOwner();
    await createApprovalGuest({
      clientId: s.client.id,
      name: 'Removida',
      email: 'removida@clinica.test',
      removedAt: new Date('2026-12-01T12:00:00.000Z'),
    });
    await createApprovalGuest({
      clientId: s.client.id,
      name: 'Ativa',
      email: 'ativa@clinica.test',
      phone: '81999990000',
      role: ApprovalRole.Follower,
      receivesEmail: false,
    });
    const rows = await exportApprovalPeopleRows(getDb(), s.client.id);
    expect(
      rows
        .filter((row) => row.tipo === 'com_conta')
        .map((row) => row.ulid)
        .sort(),
    ).toEqual([s.approver.ulid, s.viewer.ulid].sort());
    expect(rows.find((row) => row.ulid === s.viewer.ulid)).toMatchObject({
      papel: null,
      papel_efetivo: ApprovalRole.Reviewer,
      recebe_email: null,
    });
    expect(rows.filter((row) => row.tipo === 'sem_conta')).toEqual([
      expect.objectContaining({
        nome: 'Removida',
        removida_em: '2026-12-01T12:00:00.000Z',
        papel: ApprovalRole.Decider,
      }),
      expect.objectContaining({
        nome: 'Ativa',
        telefone: '81999990000',
        papel: ApprovalRole.Follower,
        recebe_email: false,
        removida_em: null,
      }),
    ]);
  });

  it('collect/reapply: pessoa removida e rebaixamento depois do ponto voltam a valer depois da restauração (duas vezes não muda nada)', async () => {
    const s = await scenarioWithOwner();
    const guest = await createApprovalGuest({ clientId: s.client.id, email: 'g@clinica.test' });
    const point = new Date(Date.now() - 1000);
    await removeApprovalGuest(s.ownerCtx, { guestUlid: guest.ulid });
    await setMemberApprovalRole(s.ownerCtx, {
      clientUlid: s.client.ulid,
      userUlid: s.approver.ulid,
      role: ApprovalRole.Reviewer,
      receivesEmail: 'default',
    });
    await setMemberApprovalRole(s.ownerCtx, {
      clientUlid: s.client.ulid,
      userUlid: s.approver.ulid,
      role: ApprovalRole.Follower,
      receivesEmail: 'default',
    });
    // Subir de papel não entra na lista (não revoga nada).
    await setMemberApprovalRole(s.ownerCtx, {
      clientUlid: s.client.ulid,
      userUlid: s.viewer.ulid,
      role: ApprovalRole.Follower,
      receivesEmail: 'default',
    });
    await setMemberApprovalRole(s.ownerCtx, {
      clientUlid: s.client.ulid,
      userUlid: s.viewer.ulid,
      role: ApprovalRole.Reviewer,
      receivesEmail: 'default',
    });
    const list = await collectApprovalPeopleRevocations(getDb(), point);
    expect(list).toEqual({
      approvalGuests: [guest.ulid],
      approvalRoleChanges: [
        `${s.approver.ulid}:${s.client.ulid}:${ApprovalRole.Decider}:${ApprovalRole.Follower}`,
      ],
    });

    // "Volta o banco" ao ponto: a pessoa volta e o papel volta ao padrão.
    await getDb()
      .update(approvalGuests)
      .set({ removedAt: null, removedBy: null })
      .where(eq(approvalGuests.id, guest.id));
    await getDb()
      .update(clientUser)
      .set({ approvalRole: null })
      .where(and(eq(clientUser.clientId, s.client.id), eq(clientUser.userId, s.approver.id)));

    expect(await reapplyApprovalPeopleRevocations(getDb(), list)).toBe(2);
    expect((await guestsOf(s.client.id))[0]?.removedAt).not.toBeNull();
    const [link] = await getDb()
      .select()
      .from(clientUser)
      .where(and(eq(clientUser.clientId, s.client.id), eq(clientUser.userId, s.approver.id)));
    expect(link?.approvalRole).toBe(ApprovalRole.Follower);
    expect(await reapplyApprovalPeopleRevocations(getDb(), list)).toBe(0);
  });
});
