import { beforeEach, describe, expect, it } from 'vitest';
import type { RequestContext } from '@/server/authz/context';
import { clientRestrictedContext, systemContext } from '@/server/authz/context';
import { PERMISSION_MODULE } from '@/server/authz/modules';
import {
  approvalPolicy,
  clientPolicy,
  commentPolicy,
  invitationPolicy,
  metricAccountDailyPolicy,
  metricPostPolicy,
  postMediaPolicy,
  postPolicy,
  postVersionPolicy,
  publishingQuotaPolicy,
  publishLogPolicy,
  reportPolicy,
  settingPolicy,
  socialAccountPolicy,
  systemHeartbeatPolicy,
  taskPolicy,
  userPolicy,
} from '@/server/authz/policies';
import { allowsGlobally, assertCan, can } from '@/server/authz/policy';
import { linkedClientIds } from '@/server/authz/tenancy';
import { ForbiddenError } from '@/server/lib/errors';
import { type AppModule, Permission, PostStatus, RoleName } from '@/shared/enums';
import { moduleCeiling } from '@/shared/rules/modules';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import {
  type ClientRow,
  createApproval,
  createClient,
  createComment,
  createPost,
  createSocialAccount,
  createTask,
  createUser,
  type UserRow,
} from '../../helpers/factories';

async function target(user: UserRow) {
  return { id: user.id, type: user.type, clientIds: await linkedClientIds(user.id) };
}

describe('policies e isolamento entre clientes', () => {
  let a: ClientRow;
  let b: ClientRow;

  beforeEach(async () => {
    await resetDb();
    a = await createClient({ name: 'Cliente A' });
    b = await createClient({ name: 'Cliente B' });
  });

  it('usuário do cliente A recebe ForbiddenError ao acessar registro do cliente B; o próprio passa', async () => {
    const aprovadorA = await createUser({ role: RoleName.ClientAdmin, clients: [a] });
    const ctx = await contextFor(aprovadorA);
    const postA = await createPost({ clientId: a.id, state: 'awaitingClient' });
    const postB = await createPost({ clientId: b.id, state: 'awaitingClient' });
    const approvalB = await createApproval({ post: postB });
    const taskB = await createTask({ clientId: b.id });

    const forbidden = (() => {
      try {
        assertCan(ctx, postPolicy, 'view', postB);
      } catch (error) {
        return error;
      }
      return null;
    })();
    expect(forbidden).toBeInstanceOf(ForbiddenError);
    expect((forbidden as ForbiddenError).status).toBe(403);
    expect(() => assertCan(ctx, postPolicy, 'decide', postB)).toThrow(ForbiddenError);
    expect(() => assertCan(ctx, approvalPolicy, 'decide', approvalB)).toThrow(ForbiddenError);
    expect(() => assertCan(ctx, clientPolicy, 'view', b)).toThrow(ForbiddenError);
    expect(() => assertCan(ctx, taskPolicy, 'view', taskB)).toThrow(ForbiddenError);

    expect(() => assertCan(ctx, postPolicy, 'view', postA)).not.toThrow();
    expect(can(ctx, postPolicy, 'decide', postA)).toBe(true);
    expect(can(ctx, clientPolicy, 'view', a)).toBe(true);
  });

  it('gestor sem vínculo não alcança o cliente; com vínculo alcança', async () => {
    const gestor = await createUser({ role: RoleName.Gestor, clients: [a] });
    const ctx = await contextFor(gestor);
    expect(can(ctx, clientPolicy, 'view', b)).toBe(false);
    expect(can(ctx, clientPolicy, 'view', a)).toBe(true);
    expect(can(ctx, clientPolicy, 'update', a)).toBe(true);
    expect(can(ctx, clientPolicy, 'manageTeam', a)).toBe(true);
    // Só o owner exclui cliente.
    expect(can(ctx, clientPolicy, 'delete', a)).toBe(false);
  });

  it('owner e admin alcançam todos os clientes; só o owner exclui', async () => {
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const admin = await contextFor(await createUser({ role: RoleName.Admin }));
    const postB = await createPost({ clientId: b.id });
    for (const ctx of [owner, admin]) {
      expect(can(ctx, clientPolicy, 'view', b)).toBe(true);
      expect(can(ctx, postPolicy, 'update', postB)).toBe(true);
    }
    expect(can(owner, clientPolicy, 'delete', b)).toBe(true);
    expect(can(admin, clientPolicy, 'delete', b)).toBe(false);
  });

  it('usuário inativo é negado por toda policy baseada em cliente', async () => {
    const inactive = await createUser({ role: RoleName.Owner, isActive: false });
    const ctx = await contextFor(inactive);
    const post = await createPost({ clientId: a.id });
    expect(can(ctx, postPolicy, 'viewAny')).toBe(false);
    expect(can(ctx, postPolicy, 'view', post)).toBe(false);
    expect(can(ctx, clientPolicy, 'view', a)).toBe(false);
    // Mas vê a si mesmo (UserPolicy).
    expect(can(ctx, userPolicy, 'view', await target(inactive))).toBe(true);
  });

  it('client_viewer vê o post mas não decide; criador edita mas não publica nem decide', async () => {
    const viewer = await contextFor(
      await createUser({ role: RoleName.ClientViewer, clients: [a] }),
    );
    const criador = await contextFor(await createUser({ role: RoleName.Criador, clients: [a] }));
    const post = await createPost({ clientId: a.id, state: 'awaitingClient' });
    expect(can(viewer, postPolicy, 'view', post)).toBe(true);
    expect(can(viewer, postPolicy, 'decide', post)).toBe(false);
    expect(can(criador, postPolicy, 'update', post)).toBe(true);
    expect(can(criador, postPolicy, 'publish', post)).toBe(false);
    expect(can(criador, postPolicy, 'decide', post)).toBe(false);
    expect(can(criador, postPolicy, 'schedule', post)).toBe(false);
  });

  it('post publicado não se edita nem se exclui; status editável segue o enum', async () => {
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [a] }));
    const published = await createPost({ clientId: a.id, state: 'published' });
    expect(can(gestor, postPolicy, 'update', published)).toBe(false);
    expect(can(gestor, postPolicy, 'delete', published)).toBe(false);
    expect(can(gestor, postPolicy, 'view', published)).toBe(true);
    const failed = await createPost({ clientId: a.id, state: 'failed' });
    expect(can(gestor, postPolicy, 'update', failed)).toBe(true);
    expect(
      can(gestor, postPolicy, 'update', { clientId: a.id, status: PostStatus.Publishing }),
    ).toBe(false);
  });

  it('cliente nunca vê comentário interno; a agência vê', async () => {
    const aprovador = await contextFor(
      await createUser({ role: RoleName.ClientAdmin, clients: [a] }),
    );
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [a] }));
    const post = await createPost({ clientId: a.id });
    const internal = await createComment({ post, internal: true });
    const external = await createComment({ post });
    expect(can(aprovador, commentPolicy, 'view', internal)).toBe(false);
    expect(can(aprovador, commentPolicy, 'view', external)).toBe(true);
    expect(can(gestor, commentPolicy, 'view', internal)).toBe(true);
    expect(can(aprovador, commentPolicy, 'createInternal')).toBe(false);
    expect(can(gestor, commentPolicy, 'createInternal')).toBe(true);
    expect(can(aprovador, commentPolicy, 'resolve', external)).toBe(false);
    expect(can(gestor, commentPolicy, 'resolve', external)).toBe(true);
  });

  it('comentário: autor edita o próprio; quem pode excluir post exclui qualquer um', async () => {
    const criadorRow = await createUser({ role: RoleName.Criador, clients: [a] });
    const criador = await contextFor(criadorRow);
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [a] }));
    const post = await createPost({ clientId: a.id });
    const mine = await createComment({ post, userId: criadorRow.id });
    const other = await createComment({ post });
    expect(can(criador, commentPolicy, 'update', mine)).toBe(true);
    expect(can(criador, commentPolicy, 'update', other)).toBe(false);
    expect(can(criador, commentPolicy, 'delete', other)).toBe(false);
    expect(can(gestor, commentPolicy, 'delete', other)).toBe(true);
  });

  it('objetos técnicos exigem usuário da agência', async () => {
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [a] }));
    const criador = await contextFor(await createUser({ role: RoleName.Criador, clients: [a] }));
    const clientUser = await contextFor(
      await createUser({ role: RoleName.ClientAdmin, clients: [a] }),
    );
    const account = await createSocialAccount({ clientId: a.id });
    const accountB = await createSocialAccount({ clientId: b.id });
    expect(can(gestor, socialAccountPolicy, 'view', account)).toBe(true);
    expect(can(gestor, socialAccountPolicy, 'reconnect', account)).toBe(true);
    expect(can(gestor, socialAccountPolicy, 'view', accountB)).toBe(false);
    expect(can(criador, socialAccountPolicy, 'viewAny')).toBe(false);
    expect(can(clientUser, socialAccountPolicy, 'viewAny')).toBe(false);
    expect(can(gestor, publishingQuotaPolicy, 'view', { socialAccount: account })).toBe(true);
    expect(can(gestor, publishingQuotaPolicy, 'view', { socialAccount: null })).toBe(false);
    expect(can(gestor, systemHeartbeatPolicy, 'viewAny')).toBe(false);
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    expect(can(owner, systemHeartbeatPolicy, 'view', {})).toBe(true);
    expect(can(owner, systemHeartbeatPolicy, 'viewAny')).toBe(true);
    // Nem o owner cria, altera ou apaga o batimento: só o worker grava (SystemHeartbeatPolicy).
    expect(can(owner, systemHeartbeatPolicy, 'create')).toBe(false);
    expect(can(owner, systemHeartbeatPolicy, 'update', {})).toBe(false);
    expect(can(owner, systemHeartbeatPolicy, 'delete', {})).toBe(false);
  });

  it('conta social, cota e log de publicação: só a agência com integrations.manage, nunca o portal; nada se cria nem se altera no log (AUTH-156, AUTH-157, AUTH-160)', async () => {
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const admin = await contextFor(await createUser({ role: RoleName.Admin }));
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [a] }));
    const criador = await contextFor(await createUser({ role: RoleName.Criador, clients: [a] }));
    const aprovador = await contextFor(
      await createUser({ role: RoleName.ClientAdmin, clients: [a] }),
    );
    const viewer = await contextFor(
      await createUser({ role: RoleName.ClientViewer, clients: [a] }),
    );
    const account = await createSocialAccount({ clientId: a.id });
    const accountB = await createSocialAccount({ clientId: b.id });
    const postA = await createPost({ clientId: a.id });
    const postB = await createPost({ clientId: b.id });

    for (const ctx of [owner, admin, gestor]) {
      expect(can(ctx, socialAccountPolicy, 'viewAny')).toBe(true);
      expect(can(ctx, socialAccountPolicy, 'create')).toBe(true);
      expect(can(ctx, publishLogPolicy, 'viewAny')).toBe(true);
      expect(can(ctx, publishingQuotaPolicy, 'viewAny')).toBe(true);
      for (const action of [
        'view',
        'update',
        'delete',
        'restore',
        'forceDelete',
        'reconnect',
      ] as const) {
        expect(can(ctx, socialAccountPolicy, action, account)).toBe(true);
      }
      expect(can(ctx, publishLogPolicy, 'view', { post: postA })).toBe(true);
      expect(can(ctx, publishLogPolicy, 'update', { post: postA })).toBe(false);
      expect(can(ctx, publishLogPolicy, 'delete', { post: postA })).toBe(false);
      expect(can(ctx, publishLogPolicy, 'create')).toBe(false);
      expect(can(ctx, publishingQuotaPolicy, 'create')).toBe(false);
    }
    // Gestor só alcança o cliente vinculado; owner e admin, todos.
    for (const action of ['view', 'delete', 'reconnect'] as const) {
      expect(can(gestor, socialAccountPolicy, action, accountB)).toBe(false);
      expect(can(owner, socialAccountPolicy, action, accountB)).toBe(true);
    }
    expect(can(gestor, publishLogPolicy, 'view', { post: postB })).toBe(false);
    expect(can(gestor, publishingQuotaPolicy, 'view', { socialAccount: accountB })).toBe(false);
    // Criador e usuários do portal: nada (objeto técnico).
    for (const ctx of [criador, aprovador, viewer]) {
      expect(can(ctx, socialAccountPolicy, 'viewAny')).toBe(false);
      expect(can(ctx, socialAccountPolicy, 'create')).toBe(false);
      expect(can(ctx, socialAccountPolicy, 'view', account)).toBe(false);
      expect(can(ctx, socialAccountPolicy, 'reconnect', account)).toBe(false);
      expect(can(ctx, socialAccountPolicy, 'delete', account)).toBe(false);
      expect(can(ctx, publishLogPolicy, 'viewAny')).toBe(false);
      expect(can(ctx, publishLogPolicy, 'view', { post: postA })).toBe(false);
      expect(can(ctx, publishingQuotaPolicy, 'view', { socialAccount: account })).toBe(false);
    }
  });

  it('registros filhos seguem o post pai; pai excluído ou ausente nega até para o owner', async () => {
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const gestorB = await contextFor(await createUser({ role: RoleName.Gestor, clients: [b] }));
    const post = await createPost({ clientId: a.id });
    expect(can(owner, postMediaPolicy, 'view', { post })).toBe(true);
    expect(can(owner, postVersionPolicy, 'view', { post })).toBe(true);
    expect(can(owner, postVersionPolicy, 'update', { post })).toBe(false);
    expect(can(owner, metricPostPolicy, 'view', { post })).toBe(true);
    expect(can(gestorB, metricPostPolicy, 'view', { post })).toBe(false);
    expect(can(owner, publishLogPolicy, 'view', { post })).toBe(true);
    const deleted = { ...post, deletedAt: new Date() };
    expect(can(owner, metricPostPolicy, 'view', { post: deleted })).toBe(false);
    expect(can(owner, publishLogPolicy, 'view', { post: null })).toBe(false);
  });

  it('filhos da conta social e mídias/versões do post: pai excluído ou ausente nega até para o owner; pai de outro cliente nega a quem não o alcança (AUTH-317)', async () => {
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const gestorB = await contextFor(await createUser({ role: RoleName.Gestor, clients: [b] }));
    const account = await createSocialAccount({ clientId: a.id });
    const post = await createPost({ clientId: a.id });
    // Pai vivo e alcançável: o owner vê.
    expect(can(owner, metricAccountDailyPolicy, 'view', { socialAccount: account })).toBe(true);
    expect(can(owner, publishingQuotaPolicy, 'view', { socialAccount: account })).toBe(true);
    // Pai de outro cliente: quem não alcança o cliente não vê.
    expect(can(gestorB, metricAccountDailyPolicy, 'view', { socialAccount: account })).toBe(false);
    expect(can(gestorB, publishingQuotaPolicy, 'view', { socialAccount: account })).toBe(false);
    expect(can(gestorB, postMediaPolicy, 'view', { post })).toBe(false);
    expect(can(gestorB, postVersionPolicy, 'view', { post })).toBe(false);
    // Pai excluído (soft delete) ou ausente: nega até para o owner.
    const deletedAccount = { ...account, deletedAt: new Date() };
    for (const socialAccount of [deletedAccount, null]) {
      expect(can(owner, metricAccountDailyPolicy, 'view', { socialAccount })).toBe(false);
      expect(can(owner, publishingQuotaPolicy, 'view', { socialAccount })).toBe(false);
    }
    const deletedPost = { ...post, deletedAt: new Date() };
    for (const parent of [deletedPost, null]) {
      expect(can(owner, postMediaPolicy, 'view', { post: parent })).toBe(false);
      expect(can(owner, postMediaPolicy, 'update', { post: parent })).toBe(false);
      expect(can(owner, postVersionPolicy, 'view', { post: parent })).toBe(false);
    }
  });

  it('a autorização segue o papel global (users.role), não o do vínculo com o cliente (client_user.role); sem atalho de owner fora das policies (AUTH-068, AUTH-223)', async () => {
    const post = await createPost({ clientId: a.id, state: 'awaitingClient' });
    // Criador global vinculado ao cliente como gestor: continua sem publicar nem agendar.
    const criadorComoGestor = await contextFor(
      await createUser({ role: RoleName.Criador, clients: [{ client: a, role: RoleName.Gestor }] }),
    );
    expect(can(criadorComoGestor, postPolicy, 'view', post)).toBe(true);
    expect(can(criadorComoGestor, postPolicy, 'publish', post)).toBe(false);
    expect(can(criadorComoGestor, postPolicy, 'schedule', post)).toBe(false);
    expect(allowsGlobally(criadorComoGestor, Permission.PostsPublish)).toBe(false);
    // Gestor global vinculado como criador: publica e agenda pelo papel global.
    const gestorComoCriador = await contextFor(
      await createUser({ role: RoleName.Gestor, clients: [{ client: a, role: RoleName.Criador }] }),
    );
    expect(can(gestorComoCriador, postPolicy, 'publish', post)).toBe(true);
    expect(can(gestorComoCriador, postPolicy, 'schedule', post)).toBe(true);
    // Visualizador global vinculado como aprovador: não decide.
    const viewerComoAprovador = await contextFor(
      await createUser({
        role: RoleName.ClientViewer,
        clients: [{ client: a, role: RoleName.ClientAdmin }],
      }),
    );
    expect(can(viewerComoAprovador, postPolicy, 'view', post)).toBe(true);
    expect(can(viewerComoAprovador, postPolicy, 'decide', post)).toBe(false);
    // Owner não tem atalho: o que a policy nega (versão é só leitura) continua negado.
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    expect(can(owner, postVersionPolicy, 'update', { post })).toBe(false);
  });

  it('relatório: cliente baixa; só a agência gera e apaga', async () => {
    const aprovador = await contextFor(
      await createUser({ role: RoleName.ClientAdmin, clients: [a] }),
    );
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [a] }));
    const report = { clientId: a.id };
    expect(can(aprovador, reportPolicy, 'view', report)).toBe(true);
    expect(can(aprovador, reportPolicy, 'create')).toBe(false);
    expect(can(aprovador, reportPolicy, 'delete', report)).toBe(false);
    expect(can(gestor, reportPolicy, 'create')).toBe(true);
    expect(can(gestor, reportPolicy, 'delete', report)).toBe(true);
    expect(can(aprovador, reportPolicy, 'view', { clientId: b.id })).toBe(false);
  });

  it('configuração com cliente (sem uso no Laravel nem aqui): owner e admin alcançam qualquer cliente; gestor vinculado não, por não ter settings.manage (AUTH-159, CLIENTES-119)', async () => {
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const admin = await contextFor(await createUser({ role: RoleName.Admin }));
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [a] }));
    for (const ctx of [owner, admin]) {
      for (const action of ['view', 'update', 'delete'] as const) {
        expect(can(ctx, settingPolicy, action, { clientId: a.id })).toBe(true);
        expect(can(ctx, settingPolicy, action, { clientId: b.id })).toBe(true);
      }
      expect(can(ctx, settingPolicy, 'create')).toBe(true);
    }
    for (const action of ['view', 'update', 'delete'] as const) {
      expect(can(gestor, settingPolicy, action, { clientId: a.id })).toBe(false);
    }
    expect(can(gestor, settingPolicy, 'create')).toBe(false);
  });

  it('configurações e convites da agência só para owner/admin; convite de cliente para quem alcança', async () => {
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const admin = await contextFor(await createUser({ role: RoleName.Admin }));
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [a] }));
    const aprovador = await contextFor(
      await createUser({ role: RoleName.ClientAdmin, clients: [a] }),
    );
    for (const ctx of [owner, admin]) {
      expect(can(ctx, settingPolicy, 'viewAny')).toBe(true);
      expect(can(ctx, settingPolicy, 'update', { clientId: null })).toBe(true);
    }
    expect(can(gestor, settingPolicy, 'viewAny')).toBe(false);
    expect(can(aprovador, settingPolicy, 'viewAny')).toBe(false);

    const agencyInvite = { clientId: null, role: RoleName.Gestor };
    const clientInvite = (clientId: number) => ({ clientId, role: RoleName.ClientViewer });
    expect(can(gestor, invitationPolicy, 'create')).toBe(true);
    expect(can(gestor, invitationPolicy, 'view', agencyInvite)).toBe(false);
    expect(can(gestor, invitationPolicy, 'revoke', clientInvite(a.id))).toBe(true);
    expect(can(gestor, invitationPolicy, 'revoke', clientInvite(b.id))).toBe(false);
    // ESPEC-FASE-5, P-D20: `users.invite` do client_admin passa pela área `clientes`, que o portal
    // não tem — com módulos, nunca passa para usuário do cliente (endurecimento; não havia tela).
    expect(can(aprovador, invitationPolicy, 'view', clientInvite(a.id))).toBe(false);
    expect(can(admin, invitationPolicy, 'view', agencyInvite)).toBe(true);
  });

  it('convite de papel de agência com cliente: só owner/admin, nem quem alcança o cliente (divergência, ARQUITETURA 5.1)', async () => {
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const admin = await contextFor(await createUser({ role: RoleName.Admin }));
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [a] }));
    const aprovador = await contextFor(
      await createUser({ role: RoleName.ClientAdmin, clients: [a] }),
    );
    for (const role of RoleName.agencyRoles()) {
      const invitation = { clientId: a.id, role };
      for (const action of ['view', 'update', 'delete', 'revoke'] as const) {
        expect(can(owner, invitationPolicy, action, invitation)).toBe(true);
        expect(can(admin, invitationPolicy, action, invitation)).toBe(true);
        expect(can(gestor, invitationPolicy, action, invitation)).toBe(false);
        expect(can(aprovador, invitationPolicy, action, invitation)).toBe(false);
      }
    }
    for (const role of RoleName.clientRoles()) {
      expect(can(gestor, invitationPolicy, 'revoke', { clientId: a.id, role })).toBe(true);
      // P-D20 (ESPEC-FASE-5): o client_admin não cuida de convites (a área Clientes não existe no
      // portal).
      expect(can(aprovador, invitationPolicy, 'revoke', { clientId: a.id, role })).toBe(false);
    }
  });

  it('UserPolicy: cliente não vê agência; demais só quem compartilha cliente', async () => {
    const gestorRow = await createUser({ role: RoleName.Gestor, clients: [a] });
    const gestor = await contextFor(gestorRow);
    const aprovadorRow = await createUser({ role: RoleName.ClientAdmin, clients: [a] });
    const aprovador = await contextFor(aprovadorRow);
    const viewerB = await createUser({ role: RoleName.ClientViewer, clients: [b] });
    const viewerA = await createUser({ role: RoleName.ClientViewer, clients: [a] });
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));

    expect(can(gestor, userPolicy, 'view', await target(aprovadorRow))).toBe(true);
    expect(can(gestor, userPolicy, 'view', await target(viewerB))).toBe(false);
    expect(can(aprovador, userPolicy, 'view', await target(gestorRow))).toBe(false);
    expect(can(aprovador, userPolicy, 'view', await target(viewerA))).toBe(true);
    // P-D20 (ESPEC-FASE-5): `users.manage` do client_admin passa pela área `configuracoes`, que o
    // portal não tem; ele continua editando a si mesmo.
    expect(can(aprovador, userPolicy, 'update', await target(viewerA))).toBe(false);
    expect(can(aprovador, userPolicy, 'update', await target(aprovadorRow))).toBe(true);
    expect(can(gestor, userPolicy, 'update', await target(aprovadorRow))).toBe(false);
    expect(can(gestor, userPolicy, 'update', await target(gestorRow))).toBe(true);
    expect(can(owner, userPolicy, 'delete', await target(viewerB))).toBe(true);
    expect(can(aprovador, userPolicy, 'delete', await target(aprovadorRow))).toBe(false);
  });

  it('contexto do link mágico (sem usuário) é negado pelas policies; o de sistema passa', async () => {
    const post = await createPost({ clientId: a.id });
    const magic: RequestContext = clientRestrictedContext(a.id);
    expect(can(magic, postPolicy, 'view', post)).toBe(false);
    expect(can(systemContext(), postPolicy, 'view', post)).toBe(true);
    expect(can(systemContext(), postVersionPolicy, 'create')).toBe(false);
  });

  it('ApprovalPolicy por papel: viewAny/create globais, view/update/decide/delete pelo cliente da aprovação (AUTH-137)', async () => {
    const approvalA = await createApproval({
      post: await createPost({ clientId: a.id, state: 'awaitingClient' }),
    });
    const approvalB = await createApproval({
      post: await createPost({ clientId: b.id, state: 'awaitingClient' }),
    });
    type Row = [boolean, boolean, boolean, boolean, boolean, boolean];
    // [viewAny, create, view, update, decide, delete] no cliente A (o do vínculo) e no B.
    const expected: Record<RoleName, { a: Row; b: Row }> = {
      [RoleName.Owner]: {
        a: [true, true, true, true, true, true],
        b: [true, true, true, true, true, true],
      },
      [RoleName.Admin]: {
        a: [true, true, true, true, true, true],
        b: [true, true, true, true, true, true],
      },
      [RoleName.Gestor]: {
        a: [true, true, true, false, false, true],
        b: [true, true, false, false, false, false],
      },
      [RoleName.Criador]: {
        a: [true, false, true, false, false, false],
        b: [true, false, false, false, false, false],
      },
      [RoleName.ClientAdmin]: {
        a: [true, false, true, true, true, false],
        b: [true, false, false, false, false, false],
      },
      [RoleName.ClientViewer]: {
        a: [true, false, true, false, false, false],
        b: [true, false, false, false, false, false],
      },
    };
    const row = (ctx: RequestContext, approval: typeof approvalA): Row => [
      can(ctx, approvalPolicy, 'viewAny'),
      can(ctx, approvalPolicy, 'create'),
      can(ctx, approvalPolicy, 'view', approval),
      can(ctx, approvalPolicy, 'update', approval),
      can(ctx, approvalPolicy, 'decide', approval),
      can(ctx, approvalPolicy, 'delete', approval),
    ];
    for (const role of RoleName.values) {
      const ctx = await contextFor(await createUser({ role, clients: [a] }));
      expect(row(ctx, approvalA), `${role} no cliente A`).toEqual(expected[role].a);
      expect(row(ctx, approvalB), `${role} no cliente B`).toEqual(expected[role].b);
    }
    // Inativo e sem papel: nada.
    for (const user of [
      await createUser({ role: RoleName.Owner, isActive: false }),
      await createUser(),
    ]) {
      expect(row(await contextFor(user), approvalA)).toEqual([
        false,
        false,
        false,
        false,
        false,
        false,
      ]);
    }
  });

  it('matriz de permissões por papel: allowsGlobally segue Permission.forRole de cada papel (módulos nulos = o teto do papel; o módulo nunca dá o que o papel não dá)', async () => {
    // A chamada sem as sobrecargas: percorre as 32 permissões, com a área nas compartilhadas.
    const check = allowsGlobally as (
      ctx: RequestContext,
      permission: Permission,
      area?: AppModule,
    ) => boolean;
    for (const role of RoleName.values) {
      const user = await createUser({ role, clients: [a] });
      const ctx = await contextFor(user);
      const ceiling = new Set(moduleCeiling(user.type, role));
      for (const permission of Permission.values) {
        const rule = PERMISSION_MODULE[permission];
        if (rule === 'base') {
          expect(check(ctx, permission), `${role} × ${permission}`).toBe(
            Permission.roleHas(role, permission),
          );
        } else if (typeof rule === 'string') {
          // Com módulos nulos, toda permissão exclusiva que o papel tem está no teto dele.
          expect(check(ctx, permission), `${role} × ${permission}`).toBe(
            Permission.roleHas(role, permission),
          );
          if (Permission.roleHas(role, permission)) {
            expect(ceiling.has(rule), `${role} × ${permission} no teto`).toBe(true);
          }
        } else {
          for (const area of rule) {
            expect(check(ctx, permission, area), `${role} × ${permission} (${area})`).toBe(
              Permission.roleHas(role, permission) && ceiling.has(area),
            );
          }
        }
      }
    }
    // Sem papel: nenhuma permissão.
    const none = await contextFor(await createUser());
    expect(
      Permission.values.some((permission) => {
        const rule = PERMISSION_MODULE[permission];
        return typeof rule === 'string'
          ? check(none, permission)
          : rule.some((area) => check(none, permission, area));
      }),
    ).toBe(false);
  });
});
