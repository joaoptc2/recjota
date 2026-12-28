import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { hashToken } from '@/server/auth/tokens';
import { getDb } from '@/server/db/client';
import { activityLog, clientUser, invitations, MorphType, users } from '@/server/db/schema';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { changeUserRole } from '@/server/modules/users/actions/change-user-role';
import {
  linkUserToClient,
  unlinkUserFromClient,
} from '@/server/modules/users/actions/client-membership';
import { resendInvitation } from '@/server/modules/users/actions/resend-invitation';
import {
  getClientPeople,
  inviteFormOptions,
  listAgencyUsers,
  listPendingInvitations,
} from '@/server/modules/users/queries';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createInvitation,
  createUser,
  daysFromNow,
  hoursFromNow,
} from '../../helpers/factories';
import { linkIn, mailsTo, useInlineMail } from '../../helpers/mail';

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('Esperava uma recusa, mas a chamada terminou sem erro.');
    },
    (error: unknown) => error,
  );
}

describe('gestão de usuários: listas', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('usuários da agência: só equipe, por nome, inativos incluídos, excluídos não; flags de ação (AUTH-055, AUTH-185, AUTH-186)', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Ana Owner' });
    const other = await createUser({ role: RoleName.Owner, name: 'Bruno Owner' });
    const gestor = await createUser({ role: RoleName.Gestor, name: 'ébano Gestor' });
    const inactive = await createUser({ role: RoleName.Criador, name: 'Carla', isActive: false });
    await createUser({ role: RoleName.Admin, name: 'Excluído', deletedAt: new Date() });
    await createUser({ role: RoleName.ClientAdmin, name: 'Aprovador' });
    await createUser({ role: null, name: 'Davi Sem Papel' });

    const list = await listAgencyUsers(await contextFor(owner));
    expect(list.map((item) => item.name)).toEqual([
      'Ana Owner',
      'Bruno Owner',
      'Carla',
      'Davi Sem Papel',
      'ébano Gestor',
    ]);
    const byName = Object.fromEntries(list.map((item) => [item.name, item]));
    expect(byName['Ana Owner']).toMatchObject({
      ulid: owner.ulid,
      isSelf: true,
      canToggle: false,
      roleOptions: [],
      roleLabel: 'Proprietário',
    });
    expect(byName.Carla).toMatchObject({
      isActive: false,
      canToggle: true,
      roleLabel: 'Criador de conteúdo',
    });
    expect(byName['Davi Sem Papel']?.roleLabel).toBe('Sem papel');
    // Owner pode dar o papel de proprietário.
    expect(byName['ébano Gestor']?.roleOptions.map((option) => option.value)).toEqual([
      'owner',
      'admin',
      'gestor',
      'criador',
    ]);
    expect(byName['Bruno Owner']?.roleOptions).toHaveLength(4);

    // Admin: vê "Desativar" no owner (AUTH-329), mas não muda o papel dele nem dá "owner".
    const admin = await createUser({ role: RoleName.Admin, name: 'Alice Admin' });
    const adminView = Object.fromEntries(
      (await listAgencyUsers(await contextFor(admin))).map((item) => [item.name, item]),
    );
    expect(adminView['Ana Owner']).toMatchObject({ canToggle: true, roleOptions: [] });
    expect(adminView['ébano Gestor']?.roleOptions.map((option) => option.value)).toEqual([
      'admin',
      'gestor',
      'criador',
    ]);
    expect(other.ulid).toBe(byName['Bruno Owner']?.ulid);
    expect(gestor.ulid).toBe(byName['ébano Gestor']?.ulid);
    expect(inactive.ulid).toBe(byName.Carla?.ulid);

    // Gestor e criador não listam a equipe (sem users.manage nem users.invite para o criador).
    const criador = await createUser({ role: RoleName.Criador });
    expect(await rejection(listAgencyUsers(await contextFor(criador)))).toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('usuários da agência: o gestor não abre a lista da equipe (users.invite na área Configurações, que o teto dele não tem; ESPEC-FASE-5, P-D5)', async () => {
    const clientA = await createClient();
    const clientB = await createClient();
    const gestor = await createUser({
      role: RoleName.Gestor,
      name: 'Gestor A',
      clients: [clientA],
    });
    await createUser({ role: RoleName.Criador, name: 'Colega A', clients: [clientA] });
    await createUser({ role: RoleName.Criador, name: 'Criador B', clients: [clientB] });
    await createUser({ role: RoleName.Owner, name: 'Dona' });

    // A lista mora em Configurações (que o gestor nunca abriu: `settings.manage`); com módulos, o
    // `users.invite` dele vale só na área Clientes (convidar pela página do cliente).
    expect(await rejection(listAgencyUsers(await contextFor(gestor)))).toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('convites pendentes: só utilizáveis, do mais novo ao mais antigo, com cliente e validade no fuso de quem vê (AUTH-188)', async () => {
    const owner = await createUser({ role: RoleName.Owner, timezone: 'America/Sao_Paulo' });
    const acme = await createClient({ name: 'Acme Café' });
    const { invitation: older } = await createInvitation({
      email: 'velho@x.test',
      createdAt: hoursFromNow(-2),
      // Data fixa bem no futuro: a lista só traz convites ainda utilizáveis, e uma data
      // próxima faria o teste quebrar sozinho quando ela passasse.
      expiresAt: new Date('2099-01-08T02:30:00Z'),
    });
    const { invitation: newer } = await createInvitation({
      email: 'novo@x.test',
      name: null,
      role: RoleName.ClientAdmin,
      type: 'client',
      clientId: acme.id,
      createdAt: hoursFromNow(-1),
    });
    await createInvitation({ state: 'expired' });
    await createInvitation({ state: 'accepted' });
    await createInvitation({ revokedAt: new Date() });

    const list = await listPendingInvitations(await contextFor(owner));
    expect(list.map((item) => item.email)).toEqual(['novo@x.test', 'velho@x.test']);
    expect(list[0]).toMatchObject({
      ulid: newer.ulid,
      name: null,
      roleLabel: 'Aprovador do cliente',
      clientName: 'Acme Café',
      canRevoke: true,
    });
    // 02:30 UTC do dia 8 = 23:30 do dia 7 em Brasília.
    expect(list[1]).toMatchObject({ ulid: older.ulid, clientName: null, expiresOn: '07/01/2099' });

    // Só os do cliente, quando pedido.
    expect(
      (await listPendingInvitations(await contextFor(owner), { clientId: acme.id })).map(
        (item) => item.email,
      ),
    ).toEqual(['novo@x.test']);
  });

  it('convite pendente de cliente excluído (soft delete) não mostra o nome do cliente, como a relação nula do Laravel (AUTH-188)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gone = await createClient({ name: 'Cliente Excluído', deletedAt: new Date() });
    await createInvitation({
      email: 'orfao@x.test',
      role: RoleName.ClientViewer,
      type: 'client',
      clientId: gone.id,
    });
    const list = await listPendingInvitations(await contextFor(owner));
    expect(list.map((item) => [item.email, item.clientName])).toEqual([['orfao@x.test', null]]);
  });

  it('pessoas com acesso: vinculados por nome com selo de desativado, convites do cliente e o que o autor pode fazer', async () => {
    const acme = await createClient({ name: 'Acme' });
    const other = await createClient({ name: 'Outro' });
    const gestor = await createUser({ role: RoleName.Gestor, name: 'Gabriel', clients: [acme] });
    await createUser({
      role: RoleName.ClientAdmin,
      name: 'Marcos',
      clients: [{ client: acme, isPrimaryContact: true }],
    });
    await createUser({
      role: RoleName.ClientViewer,
      name: 'Bia',
      isActive: false,
      clients: [acme],
    });
    await createUser({
      role: RoleName.Criador,
      name: 'Excluída',
      deletedAt: new Date(),
      clients: [acme],
    });
    const criadorLivre = await createUser({
      role: RoleName.Criador,
      name: 'Carla',
      clients: [other],
    });
    const criadorAlheio = await createUser({ role: RoleName.Criador, name: 'Zeca' });
    await createInvitation({
      email: 'convite@acme.test',
      role: RoleName.ClientViewer,
      type: 'client',
      clientId: acme.id,
    });
    await createInvitation({
      email: 'outro@x.test',
      role: RoleName.ClientViewer,
      type: 'client',
      clientId: other.id,
    });

    const owner = await createUser({ role: RoleName.Owner });
    const people = await getClientPeople(await contextFor(owner), acme.ulid);
    expect(
      people.members.map((member) => [member.name, member.isActive, member.roleLabel]),
    ).toEqual([
      ['Bia', false, 'Visualizador do cliente'],
      ['Gabriel', true, 'Gestor de contas'],
      ['Marcos', true, 'Aprovador do cliente'],
    ]);
    expect(people.members.find((member) => member.name === 'Marcos')).toMatchObject({
      isPrimaryContact: true,
      canUnlink: true,
      roleOptions: [
        { value: 'client_admin', label: 'Aprovador do cliente' },
        { value: 'client_viewer', label: 'Visualizador do cliente' },
      ],
    });
    // Equipe da agência não muda de papel aqui (é em Configurações).
    expect(people.members.find((member) => member.name === 'Gabriel')?.roleOptions).toEqual([]);
    expect(people.invitations.map((item) => item.email)).toEqual(['convite@acme.test']);
    expect(people.canManageTeam).toBe(true);
    expect(people.linkable.map((item) => item.label)).toEqual([
      `Carla · Criador de conteúdo · ${criadorLivre.email}`,
      `Zeca · Criador de conteúdo · ${criadorAlheio.email}`,
    ]);
    expect(people.invite.roles.map((role) => role.value)).toEqual([
      'owner',
      'admin',
      'gestor',
      'criador',
      'client_admin',
      'client_viewer',
    ]);
    expect(people.invite.defaultRole).toBe('client_admin');

    // Gestor: só papéis de cliente no convite, e só vê para vincular quem divide cliente com ele.
    const gestorPeople = await getClientPeople(await contextFor(gestor), acme.ulid);
    expect(gestorPeople.invite.roles.map((role) => role.value)).toEqual([
      'client_admin',
      'client_viewer',
    ]);
    expect(gestorPeople.linkable).toEqual([]);
    expect(gestorPeople.members.find((member) => member.name === 'Gabriel')).toMatchObject({
      isSelf: true,
      canUnlink: false,
    });
    // Gestor não muda papel de usuário do cliente (sem users.manage).
    expect(gestorPeople.members.every((member) => member.roleOptions.length === 0)).toBe(true);

    // Criador do cliente vê a lista, mas não gerencia nem convida.
    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    const criadorPeople = await getClientPeople(await contextFor(criador), acme.ulid);
    expect(criadorPeople).toMatchObject({ canManageTeam: false, linkable: [], invitations: [] });
    expect(criadorPeople.invite.canInvite).toBe(false);

    // Gestor de outro cliente: 403.
    const gestorOutro = await createUser({ role: RoleName.Gestor, clients: [other] });
    expect(
      await rejection(getClientPeople(await contextFor(gestorOutro), acme.ulid)),
    ).toBeInstanceOf(ForbiddenError);
  });

  it('formulário de convite de Configurações: só papéis de agência; owner só para quem é owner; gestor pré-selecionado (AUTH-038, AUTH-039)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });
    const gestor = await createUser({ role: RoleName.Gestor });
    expect(inviteFormOptions(await contextFor(owner), 'agency')).toEqual({
      canInvite: true,
      roles: [
        { value: 'owner', label: 'Proprietário' },
        { value: 'admin', label: 'Administrador' },
        { value: 'gestor', label: 'Gestor de contas' },
        { value: 'criador', label: 'Criador de conteúdo' },
      ],
      defaultRole: 'gestor',
      // Bloco "Acesso" do convite (ESPEC-FASE-5, P.5): o owner escolhe módulos de todo papel menos
      // o de proprietário (que sempre tem todos).
      modules: expect.objectContaining({ canChoose: true, note: null }),
    });
    expect(
      Object.keys(inviteFormOptions(await contextFor(owner), 'agency').modules.byRole),
    ).toEqual(['admin', 'gestor', 'criador']);
    expect(
      inviteFormOptions(await contextFor(admin), 'agency').roles.map((role) => role.value),
    ).toEqual(['admin', 'gestor', 'criador']);
    expect(inviteFormOptions(await contextFor(gestor), 'agency')).toMatchObject({
      canInvite: false,
      roles: [],
    });
  });
});

describe('gestão de usuários: mudar papel', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('owner promove gestor a admin: vínculos acompanham e a auditoria registra antes e depois', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, name: 'Gabriel', clients: [client] });

    const result = await changeUserRole(await contextFor(owner), gestor.ulid, { role: 'admin' });
    expect(result).toEqual({
      message: 'Gabriel agora é Administrador.',
      changed: true,
      reviewHref: null,
    });
    const [row] = await getDb().select().from(users).where(eq(users.id, gestor.id));
    expect(row?.role).toBe('admin');
    const [link] = await getDb().select().from(clientUser).where(eq(clientUser.userId, gestor.id));
    expect(link?.role).toBe('admin');
    const [log] = await getDb().select().from(activityLog);
    expect(log).toMatchObject({
      logName: 'User',
      event: 'role_changed',
      subjectType: MorphType.User,
      subjectId: gestor.id,
      causerId: owner.id,
      properties: { attributes: { role: 'admin' }, old: { role: 'gestor' } },
    });

    // Mesmo papel: nada muda.
    expect(await changeUserRole(await contextFor(owner), gestor.ulid, { role: 'admin' })).toEqual({
      message: 'Gabriel já é Administrador. Nada mudou.',
      changed: false,
      reviewHref: null,
    });
  });

  it('regras de proprietário: admin não dá nem tira "owner"; ninguém muda o próprio papel', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Ana' });
    const admin = await createUser({ role: RoleName.Admin });
    const gestor = await createUser({ role: RoleName.Gestor });
    const adminCtx = await contextFor(admin);

    const promote = await rejection(changeUserRole(adminCtx, gestor.ulid, { role: 'owner' }));
    expect(promote).toBeInstanceOf(DomainError);
    expect((promote as DomainError).message).toBe(
      'Só o proprietário da agência pode dar ou tirar o papel de proprietário.',
    );
    expect((promote as DomainError).status).toBe(403);
    expect(
      ((await rejection(changeUserRole(adminCtx, owner.ulid, { role: 'gestor' }))) as Error)
        .message,
    ).toBe('Só o proprietário da agência pode dar ou tirar o papel de proprietário.');

    const self = await rejection(
      changeUserRole(await contextFor(owner), owner.ulid, { role: 'admin' }),
    );
    expect((self as Error).message).toBe(
      'Você não pode mudar o próprio papel. Peça a outro administrador.',
    );

    // Owner promove outro a owner e depois rebaixa (há outro owner ativo).
    const ownerCtx = await contextFor(owner);
    await changeUserRole(ownerCtx, gestor.ulid, { role: 'owner' });
    await changeUserRole(ownerCtx, gestor.ulid, { role: 'criador' });
    const [row] = await getDb().select().from(users).where(eq(users.id, gestor.id));
    expect(row?.role).toBe('criador');
  });

  it('o último proprietário ativo nunca perde o papel (trava com a desativação)', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Única' });
    // Autor owner inativo (chamada direta, como no teste do Laravel): a policy já nega.
    const inactiveOwner = await createUser({ role: RoleName.Owner, isActive: false });
    expect(
      await rejection(
        changeUserRole(await contextFor(inactiveOwner), owner.ulid, { role: 'admin' }),
      ),
    ).toBeInstanceOf(ForbiddenError);

    // Dois owners ativos que se rebaixam ao mesmo tempo: sobra um.
    const second = await createUser({ role: RoleName.Owner, name: 'Segunda' });
    const results = await Promise.allSettled([
      changeUserRole(await contextFor(owner), second.ulid, { role: 'admin' }),
      changeUserRole(await contextFor(second), owner.ulid, { role: 'admin' }),
    ]);
    const owners = await getDb()
      .select()
      .from(users)
      .where(
        and(eq(users.role, RoleName.Owner), eq(users.isActive, true), isNull(users.deletedAt)),
      );
    expect(owners).toHaveLength(1);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((result) => result.status === 'rejected');
    expect(failed?.status === 'rejected' && (failed.reason as Error)).toBeInstanceOf(Error);
  });

  it('papel fora do tipo do usuário é recusado; usuário do cliente troca entre aprovador e visualizador', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor });
    const viewer = await createUser({
      role: RoleName.ClientViewer,
      name: 'Júlia',
      clients: [client],
    });
    const ctx = await contextFor(owner);

    const wrong = await rejection(changeUserRole(ctx, gestor.ulid, { role: 'client_admin' }));
    expect(wrong).toBeInstanceOf(ValidationError);
    expect((wrong as ValidationError).fieldErrors.role?.[0]).toContain(
      'Escolha um papel da equipe',
    );
    const wrongClient = await rejection(changeUserRole(ctx, viewer.ulid, { role: 'gestor' }));
    expect((wrongClient as ValidationError).fieldErrors.role?.[0]).toContain(
      'Escolha um papel do cliente',
    );
    expect(
      ((await rejection(changeUserRole(ctx, viewer.ulid, { role: 'chefe' }))) as ValidationError)
        .fieldErrors,
    ).toEqual({ role: ['Escolha um papel válido.'] });

    const result = await changeUserRole(ctx, viewer.ulid, { role: 'client_admin' });
    expect(result.message).toBe('Júlia agora é Aprovador do cliente.');
    const [link] = await getDb().select().from(clientUser).where(eq(clientUser.userId, viewer.id));
    expect(link?.role).toBe('client_admin');
  });

  it('gestor e criador não mudam papel (403); ULID inexistente → 404', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    expect(
      await rejection(changeUserRole(await contextFor(gestor), criador.ulid, { role: 'gestor' })),
    ).toBeInstanceOf(ForbiddenError);
    const owner = await createUser({ role: RoleName.Owner });
    expect(
      await rejection(changeUserRole(await contextFor(owner), 'nao-existe', { role: 'gestor' })),
    ).toBeInstanceOf(NotFoundError);
  });

  it('aprovador do cliente não muda papel de colega (403) nem toca o vínculo com outro cliente (AUTH-312)', async () => {
    const clientA = await createClient({ name: 'Cliente A' });
    const clientB = await createClient({ name: 'Cliente B' });
    const approverA = await createUser({ role: RoleName.ClientAdmin, clients: [clientA] });
    const otherApprover = await createUser({ role: RoleName.ClientAdmin, clients: [clientA] });
    // Visualizador ligado a A e a B (o pivot é N:N; pode vir da importação).
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [clientA, clientB] });
    const ctx = await contextFor(approverA);

    expect(
      await rejection(changeUserRole(ctx, viewer.ulid, { role: 'client_admin' })),
    ).toBeInstanceOf(ForbiddenError);
    expect(
      await rejection(changeUserRole(ctx, otherApprover.ulid, { role: 'client_viewer' })),
    ).toBeInstanceOf(ForbiddenError);

    const links = await getDb()
      .select({ userId: clientUser.userId, clientId: clientUser.clientId, role: clientUser.role })
      .from(clientUser)
      .where(eq(clientUser.clientId, clientB.id));
    expect(links).toEqual([{ userId: viewer.id, clientId: clientB.id, role: 'client_viewer' }]);
    const roles = await getDb()
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(eq(users.type, 'client'))
      .orderBy(users.id);
    expect(roles).toEqual([
      { id: approverA.id, role: 'client_admin' },
      { id: otherApprover.id, role: 'client_admin' },
      { id: viewer.id, role: 'client_viewer' },
    ]);
    const roleLogs = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.event, 'role_changed'));
    expect(roleLogs).toHaveLength(0);

    // A página do cliente não oferece "Mudar papel" a quem não é owner/admin.
    const people = await getClientPeople(ctx, clientA.ulid);
    expect(people.members.every((member) => member.roleOptions.length === 0)).toBe(true);

    // Owner/admin continuam mudando, e o papel acompanha em todos os vínculos.
    const admin = await createUser({ role: RoleName.Admin });
    await changeUserRole(await contextFor(admin), viewer.ulid, { role: 'client_admin' });
    const after = await getDb()
      .select({ role: clientUser.role })
      .from(clientUser)
      .where(eq(clientUser.userId, viewer.id));
    expect(after.map((row) => row.role)).toEqual(['client_admin', 'client_admin']);
  });
});

describe('gestão de usuários: reenviar convite', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('gera link novo (o anterior para de valer), mais 7 dias e e-mail; aceito ou cancelado → 409', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const acme = await createClient({ name: 'Acme' });
    const { invitation, token } = await createInvitation({
      email: 'aprovador@acme.test',
      name: 'Marcos',
      role: RoleName.ClientAdmin,
      type: 'client',
      clientId: acme.id,
      expiresAt: daysFromNow(1),
    });

    const result = await resendInvitation(await contextFor(owner), invitation.ulid);
    expect(result.message).toBe(
      'Convite reenviado para aprovador@acme.test. O link anterior deixou de funcionar e o novo vale por 7 dias.',
    );
    const all = await getDb()
      .select()
      .from(invitations)
      .where(eq(invitations.email, 'aprovador@acme.test'));
    expect(all).toHaveLength(2);
    const old = all.find((row) => row.id === invitation.id);
    const fresh = all.find((row) => row.id !== invitation.id);
    expect(old?.revokedAt).not.toBeNull();
    expect(fresh).toMatchObject({
      name: 'Marcos',
      role: 'client_admin',
      clientId: acme.id,
      revokedAt: null,
    });
    expect(fresh?.token).not.toBe(hashToken(token));
    const days = ((fresh?.expiresAt.getTime() ?? 0) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    const [mail] = mailsTo('aprovador@acme.test');
    const newToken = linkIn(mail as NonNullable<typeof mail>, '/convite/').pathname.replace(
      '/convite/',
      '',
    );
    expect(fresh?.token).toBe(hashToken(newToken));

    // O antigo (cancelado agora) não pode ser reenviado.
    const again = await rejection(resendInvitation(await contextFor(owner), invitation.ulid));
    expect(again).toBeInstanceOf(DomainError);
    expect((again as DomainError).status).toBe(409);
  });

  it('client_admin de outro cliente e gestor (convite da agência) recebem 403', async () => {
    const a = await createClient();
    const b = await createClient();
    const { invitation: agencyInvite } = await createInvitation({ role: RoleName.Criador });
    const { invitation: bInvite } = await createInvitation({
      role: RoleName.ClientViewer,
      type: 'client',
      clientId: b.id,
    });
    const gestorA = await createUser({ role: RoleName.Gestor, clients: [a] });
    const adminA = await createUser({ role: RoleName.ClientAdmin, clients: [a] });
    expect(
      await rejection(resendInvitation(await contextFor(gestorA), agencyInvite.ulid)),
    ).toBeInstanceOf(ForbiddenError);
    expect(
      await rejection(resendInvitation(await contextFor(adminA), bInvite.ulid)),
    ).toBeInstanceOf(ForbiddenError);
    expect(
      await rejection(resendInvitation(await contextFor(gestorA), 'nao-existe')),
    ).toBeInstanceOf(NotFoundError);
  });
});

describe('gestão de usuários: acesso a clientes (client_user)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('owner dá acesso a um criador: vínculo com o papel global e auditoria do cliente', async () => {
    const acme = await createClient({ name: 'Acme' });
    const owner = await createUser({ role: RoleName.Owner });
    const criador = await createUser({ role: RoleName.Criador, name: 'Carla' });

    const result = await linkUserToClient(await contextFor(owner), acme.ulid, {
      userUlid: criador.ulid,
    });
    expect(result.message).toBe('Carla agora tem acesso a Acme.');
    const [link] = await getDb().select().from(clientUser).where(eq(clientUser.userId, criador.id));
    expect(link).toMatchObject({ clientId: acme.id, role: 'criador', isPrimaryContact: false });
    const [log] = await getDb().select().from(activityLog);
    expect(log).toMatchObject({
      logName: 'Client',
      event: 'member_added',
      subjectType: MorphType.Client,
      subjectId: acme.id,
      causerId: owner.id,
      properties: { user_id: criador.id, role: 'criador' },
    });

    // De novo: já tem acesso.
    const again = await rejection(
      linkUserToClient(await contextFor(owner), acme.ulid, { userUlid: criador.ulid }),
    );
    expect((again as DomainError).message).toBe('Carla já tem acesso a este cliente.');
  });

  it('só gestor/criador da agência entram assim; gestor só vincula quem ele enxerga', async () => {
    const acme = await createClient();
    const other = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });
    const aprovador = await createUser({ role: RoleName.ClientAdmin, clients: [other] });
    const ctx = await contextFor(owner);
    for (const target of [admin, aprovador]) {
      const error = await rejection(linkUserToClient(ctx, acme.ulid, { userUlid: target.ulid }));
      expect((error as ValidationError).fieldErrors.userUlid?.[0]).toContain(
        'gestor de contas ou criador de conteúdo',
      );
    }
    expect(
      ((await rejection(linkUserToClient(ctx, acme.ulid, {}))) as ValidationError).fieldErrors,
    ).toEqual({ userUlid: ['Escolha uma pessoa da equipe na lista.'] });

    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const criadorAlheio = await createUser({ role: RoleName.Criador, clients: [other] });
    const criadorColega = await createUser({ role: RoleName.Criador, clients: [acme] });
    const outroCliente = await createClient();
    // Não divide cliente com o gestor: 403.
    expect(
      await rejection(
        linkUserToClient(await contextFor(gestor), acme.ulid, { userUlid: criadorAlheio.ulid }),
      ),
    ).toBeInstanceOf(ForbiddenError);
    // Cliente que o gestor não alcança: 403 (manageTeam).
    expect(
      await rejection(
        linkUserToClient(await contextFor(gestor), outroCliente.ulid, {
          userUlid: criadorColega.ulid,
        }),
      ),
    ).toBeInstanceOf(ForbiddenError);
    // Criador não gerencia equipe.
    expect(
      await rejection(
        linkUserToClient(await contextFor(criadorColega), acme.ulid, { userUlid: gestor.ulid }),
      ),
    ).toBeInstanceOf(ForbiddenError);
  });

  it('remover acesso: o vínculo some e o contexto deixa de alcançar o cliente; não remove a si mesmo', async () => {
    const acme = await createClient({ name: 'Acme' });
    const gestor = await createUser({ role: RoleName.Gestor, name: 'Gabriel', clients: [acme] });
    const viewer = await createUser({
      role: RoleName.ClientViewer,
      name: 'Júlia',
      clients: [acme],
    });

    const result = await unlinkUserFromClient(await contextFor(gestor), acme.ulid, viewer.ulid);
    expect(result.message).toBe(
      'Júlia não tem mais acesso a Acme. Os links de aprovação enviados a essa pessoa para este cliente deixaram de valer.',
    );
    expect((await contextFor(viewer)).accessibleClientIds).toEqual([]);
    const logs = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.event, 'member_removed'));
    expect(logs[0]).toMatchObject({
      causerId: gestor.id,
      properties: { user_id: viewer.id, role: 'client_viewer' },
    });

    const self = await rejection(
      unlinkUserFromClient(await contextFor(gestor), acme.ulid, gestor.ulid),
    );
    expect((self as Error).message).toBe(
      'Você não pode remover o seu próprio acesso. Peça a outro administrador.',
    );
    const gone = await rejection(
      unlinkUserFromClient(await contextFor(gestor), acme.ulid, viewer.ulid),
    );
    expect(gone).toBeInstanceOf(NotFoundError);

    // Gestor de outro cliente: 403.
    const other = await createClient();
    const gestorOutro = await createUser({ role: RoleName.Gestor, clients: [other] });
    expect(
      await rejection(unlinkUserFromClient(await contextFor(gestorOutro), acme.ulid, gestor.ulid)),
    ).toBeInstanceOf(ForbiddenError);
  });
});
