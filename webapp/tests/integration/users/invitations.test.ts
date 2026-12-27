import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { verifyPassword } from '@/server/auth/password';
import { validateSessionToken } from '@/server/auth/session';
import { hashToken, isInvitationUsable } from '@/server/auth/tokens';
import { getDb } from '@/server/db/client';
import { activityLog, clients, clientUser, invitations, users } from '@/server/db/schema';
import { getQueue, QueueName } from '@/server/jobs/queues';
import { formatDateTime } from '@/server/lib/dates';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { acceptInvitation } from '@/server/modules/users/actions/accept-invitation';
import { inviteUser } from '@/server/modules/users/actions/invite-user';
import { resendInvitation } from '@/server/modules/users/actions/resend-invitation';
import { revokeInvitation } from '@/server/modules/users/actions/revoke-invitation';
import { toggleUserActive } from '@/server/modules/users/actions/toggle-user-active';
import { getInvitationForAcceptance, inviteFormOptions } from '@/server/modules/users/queries';
import { AppModule, RoleName, UserType } from '@/shared/enums';
import { moduleCeiling } from '@/shared/rules/modules';
import { contextFor, TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createInvitation, createUser } from '../../helpers/factories';
import { linkIn, mailsTo, useInlineMail } from '../../helpers/mail';

const PASSWORD = 'senha-do-convite-1';

async function fieldErrors(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ValidationError);
  return (error as ValidationError).fieldErrors;
}

function tokenFromMail(email: string): string {
  const [mail] = mailsTo(email);
  if (!mail) throw new Error(`Nenhum convite para ${email}`);
  return linkIn(mail, '/convite/').pathname.replace('/convite/', '');
}

describe('convites', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  describe('convidar', () => {
    it('owner convida gestor: e-mail normalizado, hash do token, 7 dias, e-mail com o link', async () => {
      const owner = await createUser({ role: RoleName.Owner, name: 'Dona Ana' });
      const ctx = await contextFor(owner);

      const result = await inviteUser(ctx, {
        name: '  Nova Pessoa ',
        email: ' Nova@Agencia.test ',
        role: RoleName.Gestor,
      });
      expect(result.message).toBe(
        'Convite enviado para nova@agencia.test. O link vale por 7 dias.',
      );
      expect(result.invitation).not.toHaveProperty('token');

      const [row] = await getDb().select().from(invitations);
      expect(row).toMatchObject({
        email: 'nova@agencia.test',
        name: 'Nova Pessoa',
        role: RoleName.Gestor,
        type: UserType.Agency,
        clientId: null,
        invitedBy: owner.id,
        acceptedAt: null,
        revokedAt: null,
      });
      const days = ((row?.expiresAt.getTime() ?? 0) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(6);
      expect(days).toBeLessThan(8);

      const mails = mailsTo('nova@agencia.test');
      expect(mails).toHaveLength(1);
      expect(mails[0]?.subject).toBe('Convite para o Recjota');
      expect(mails[0]?.html).toContain('Aceitar o convite');
      expect(mails[0]?.text).toContain('Dona Ana convidou você para entrar como Gestor de contas.');
      const token = tokenFromMail('nova@agencia.test');
      expect(token).toMatch(/^[A-Za-z0-9]{64}$/);
      expect(row?.token).toBe(hashToken(token));
      expect(row?.token).not.toBe(token);
      // O token em claro não está em lugar nenhum da tabela.
      const plain = await getDb().select().from(invitations).where(eq(invitations.token, token));
      expect(plain).toHaveLength(0);
      // Convite não é auditado (AUTH-313).
      expect(await getDb().select().from(activityLog)).toHaveLength(0);
    });

    it('sem entrega imediata, o e-mail vai para a fila mail e o job é apagado ao terminar', async () => {
      const { setMailDispatcher } = await import('@/server/mail/send');
      setMailDispatcher(null);
      const owner = await createUser({ role: RoleName.Owner });
      await inviteUser(await contextFor(owner), {
        email: 'fila@agencia.test',
        role: RoleName.Criador,
      });
      const jobs = await getQueue(QueueName.Mail).getJobs(['waiting', 'delayed']);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.name).toBe('send-mail');
      expect(jobs[0]?.data).toMatchObject({ template: 'user-invited', to: ['fila@agencia.test'] });
      expect(jobs[0]?.opts.removeOnComplete).toBe(true);
      expect(jobs[0]?.opts.removeOnFail).toBe(true);
    });

    it('recusa e-mail de usuário existente, inclusive excluído, sem gravar nem enviar', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      await createUser({ role: RoleName.Gestor, email: 'existe@agencia.test' });
      await createUser({
        role: RoleName.Gestor,
        email: 'apagado@agencia.test',
        deletedAt: new Date(),
      });
      const ctx = await contextFor(owner);
      const message =
        'Já existe um usuário com este e-mail. Se ele foi desativado, reative-o na lista de usuários.';
      for (const email of ['EXISTE@agencia.test', 'apagado@agencia.test']) {
        expect(await fieldErrors(inviteUser(ctx, { email, role: RoleName.Gestor }))).toEqual({
          email: [message],
        });
      }
      expect(await getDb().select().from(invitations)).toHaveLength(0);
      expect(mailsTo('existe@agencia.test')).toHaveLength(0);
    });

    it('papel de cliente exige cliente; o tipo segue o papel', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      const client = await createClient({ name: 'Acme', timezone: 'America/Manaus' });
      const ctx = await contextFor(owner);
      expect(
        await fieldErrors(inviteUser(ctx, { email: 'c@cliente.test', role: RoleName.ClientAdmin })),
      ).toEqual({ email: ['Convite para papel de cliente precisa indicar o cliente.'] });

      await inviteUser(ctx, {
        email: 'c@cliente.test',
        role: RoleName.ClientAdmin,
        clientUlid: client.ulid,
      });
      const [row] = await getDb().select().from(invitations);
      expect(row).toMatchObject({ type: UserType.Client, clientId: client.id });
      const [mail] = mailsTo('c@cliente.test');
      expect(mail?.text).toContain('no cliente Acme');

      expect(
        await fieldErrors(
          inviteUser(ctx, {
            email: 'x@cliente.test',
            role: RoleName.ClientViewer,
            clientUlid: '01JZZZZZZZZZZZZZZZZZZZZZZZ',
          }),
        ),
      ).toEqual({
        clientUlid: [
          'Não encontramos este cliente. Atualize a página e escolha o cliente de novo.',
        ],
      });
    });

    it('convite de Configurações (escopo da agência): papel de cliente é "Escolha um papel válido." no papel e o cliente é ignorado (AUTH-117, AUTH-038)', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      const client = await createClient();
      const ctx = await contextFor(owner);
      for (const role of [RoleName.ClientAdmin, RoleName.ClientViewer, 'chefe']) {
        expect(
          await fieldErrors(
            inviteUser(ctx, { email: 'c@cliente.test', role }, { scope: 'agency' }),
          ),
        ).toEqual({ role: ['Escolha um papel válido.'] });
        expect(
          await fieldErrors(
            inviteUser(
              ctx,
              { email: 'c@cliente.test', role, clientUlid: client.ulid },
              { scope: 'agency' },
            ),
          ),
        ).toEqual({ role: ['Escolha um papel válido.'] });
      }
      expect(await getDb().select().from(invitations)).toHaveLength(0);

      // Papel de agência com um cliente montado à mão: vira convite da agência sem cliente.
      await inviteUser(
        ctx,
        { email: 'g@agencia.test', role: RoleName.Gestor, clientUlid: client.ulid },
        { scope: 'agency' },
      );
      const [row] = await getDb().select().from(invitations);
      expect(row).toMatchObject({ type: UserType.Agency, role: RoleName.Gestor, clientId: null });
    });

    it('só owner convida owner; admin convida os demais papéis da agência', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      const admin = await createUser({ role: RoleName.Admin });
      expect(
        await fieldErrors(
          inviteUser(await contextFor(admin), { email: 'o@agencia.test', role: RoleName.Owner }),
        ),
      ).toEqual({ role: ['Escolha um papel válido.'] });
      await inviteUser(await contextFor(admin), { email: 'a@agencia.test', role: RoleName.Admin });
      await inviteUser(await contextFor(owner), { email: 'o@agencia.test', role: RoleName.Owner });
      expect(await getDb().select().from(invitations)).toHaveLength(2);
    });

    it('autorização: criador não convida; gestor só convida para os próprios clientes', async () => {
      const mine = await createClient();
      const other = await createClient();
      const criador = await createUser({ role: RoleName.Criador, clients: [mine] });
      const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });

      await expect(
        inviteUser(await contextFor(criador), { email: 'x@a.test', role: RoleName.Criador }),
      ).rejects.toBeInstanceOf(ForbiddenError);

      const gestorCtx = await contextFor(gestor);
      // Convite da agência (sem cliente) é assunto de owner/admin.
      await expect(
        inviteUser(gestorCtx, { email: 'x@a.test', role: RoleName.Criador }),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        inviteUser(gestorCtx, {
          email: 'x@a.test',
          role: RoleName.ClientAdmin,
          clientUlid: other.ulid,
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await inviteUser(gestorCtx, {
        email: 'x@a.test',
        role: RoleName.ClientAdmin,
        clientUlid: mine.ulid,
      });
      expect(await getDb().select().from(invitations)).toHaveLength(1);
    });

    it('aprovador do cliente não convida (403), tenha o e-mail conta ou não: o portal não tem tela de convite (B-02)', async () => {
      const client = await createClient();
      const other = await createClient();
      const clientAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
      await createUser({
        role: RoleName.ClientAdmin,
        email: 'diretor@concorrente.test',
        clients: [other],
      });
      await createUser({ role: RoleName.Admin, email: 'socio@agencia.test' });
      const ctx = await contextFor(clientAdmin);
      for (const [email, role] of [
        ['g@a.test', RoleName.Gestor],
        ['v@a.test', RoleName.ClientViewer],
        ['diretor@concorrente.test', RoleName.ClientViewer],
        ['socio@agencia.test', RoleName.ClientAdmin],
      ] as const) {
        await expect(
          inviteUser(ctx, { email, role, clientUlid: client.ulid }),
          email,
        ).rejects.toBeInstanceOf(ForbiddenError);
      }
      expect(await getDb().select().from(invitations)).toHaveLength(0);
      expect(mailsTo('v@a.test')).toHaveLength(0);
      expect(inviteFormOptions(ctx, { clientId: client.id })).toEqual({
        canInvite: false,
        roles: [],
        defaultRole: null,
        modules: { canChoose: false, byRole: {}, note: null },
      });
    });

    it('gestor: e-mail com conta fora do alcance dele e convite pendente de outro escopo recebem a mesma resposta neutra; owner continua com as mensagens do Laravel (B-02, AUTH-118)', async () => {
      const mine = await createClient({ name: 'Cliente A' });
      const other = await createClient({ name: 'Cliente B' });
      const owner = await createUser({ role: RoleName.Owner });
      const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
      await createUser({
        role: RoleName.ClientAdmin,
        email: 'diretor@concorrente.test',
        clients: [other],
      });
      await createUser({ role: RoleName.Admin, email: 'socio@agencia.test' });
      await createInvitation({
        email: 'pendente-b@exemplo.test',
        role: RoleName.ClientViewer,
        type: UserType.Client,
        clientId: other.id,
      });
      const gestorCtx = await contextFor(gestor);
      const neutral = {
        email: [
          'Não foi possível convidar este e-mail. Peça a um administrador da agência para conferir.',
        ],
      };
      for (const email of [
        'diretor@concorrente.test',
        'SOCIO@agencia.test',
        'pendente-b@exemplo.test',
      ]) {
        const errors = await fieldErrors(
          inviteUser(gestorCtx, { email, role: RoleName.ClientViewer, clientUlid: mine.ulid }),
        );
        expect(errors, email).toEqual(neutral);
        expect(JSON.stringify(errors)).not.toMatch(/lista de usuários|reative/);
      }
      expect(await getDb().select().from(invitations)).toHaveLength(1);

      // Owner/admin, que veem todos os usuários e convites, recebem o motivo.
      const ownerCtx = await contextFor(owner);
      expect(
        await fieldErrors(
          inviteUser(ownerCtx, {
            email: 'diretor@concorrente.test',
            role: RoleName.ClientViewer,
            clientUlid: mine.ulid,
          }),
        ),
      ).toEqual({
        email: [
          'Já existe um usuário com este e-mail. Se ele foi desativado, reative-o na lista de usuários.',
        ],
      });

      // E-mail sem conta nem convite: o gestor convida normalmente.
      const ok = await inviteUser(gestorCtx, {
        email: 'ninguem@nada.test',
        role: RoleName.ClientViewer,
        clientUlid: mine.ulid,
      });
      expect(ok.message).toBe('Convite enviado para ninguem@nada.test. O link vale por 7 dias.');
    });

    it('limite de 30 convites por hora por usuário, contando os recusados; outro usuário não é afetado (B-02, AUTH-328)', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      const admin = await createUser({ role: RoleName.Admin });
      await createUser({ role: RoleName.Gestor, email: 'existe@agencia.test' });
      const ctx = await contextFor(owner);
      for (let i = 0; i < 30; i++) {
        await fieldErrors(inviteUser(ctx, { email: 'existe@agencia.test', role: RoleName.Gestor }));
      }
      const limited = await inviteUser(ctx, {
        email: 'novo@agencia.test',
        role: RoleName.Gestor,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(limited).toBeInstanceOf(DomainError);
      expect(limited).toMatchObject({ status: 429, code: 'rate_limited' });
      expect((limited as Error).message).toMatch(
        /^Muitos convites em pouco tempo\. Aguarde \d+ minutos? e convide de novo\.$/,
      );
      expect(await getDb().select().from(invitations)).toHaveLength(0);
      expect(mailsTo('novo@agencia.test')).toHaveLength(0);

      // O limite é por autor: outro owner/admin segue convidando.
      await inviteUser(await contextFor(admin), {
        email: 'novo@agencia.test',
        role: RoleName.Gestor,
      });
      expect(await getDb().select().from(invitations)).toHaveLength(1);
    });

    it('gestor não convida papel de agência nem passando o próprio cliente (sem escalada)', async () => {
      const mine = await createClient();
      const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
      const gestorCtx = await contextFor(gestor);
      for (const role of [RoleName.Admin, RoleName.Gestor, RoleName.Criador, RoleName.Owner]) {
        await expect(
          inviteUser(gestorCtx, { email: `${role}@a.test`, role, clientUlid: mine.ulid }),
          role,
        ).rejects.toBeInstanceOf(ForbiddenError);
      }
      expect(await getDb().select().from(invitations)).toHaveLength(0);

      // Admin da agência continua convidando papel de agência, com ou sem cliente.
      const admin = await createUser({ role: RoleName.Admin });
      await inviteUser(await contextFor(admin), {
        email: 'gestor-novo@a.test',
        role: RoleName.Gestor,
        clientUlid: mine.ulid,
      });
      expect(await getDb().select().from(invitations)).toHaveLength(1);
    });

    it('novo convite revoga o pendente anterior do mesmo e-mail', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      const ctx = await contextFor(owner);
      await inviteUser(ctx, { email: 'repete@agencia.test', role: RoleName.Gestor });
      const firstToken = tokenFromMail('repete@agencia.test');
      await inviteUser(ctx, { email: 'repete@agencia.test', role: RoleName.Criador });

      const rows = await getDb()
        .select()
        .from(invitations)
        .where(eq(invitations.email, 'repete@agencia.test'));
      expect(rows).toHaveLength(2);
      expect(rows.filter((row) => row.revokedAt === null)).toHaveLength(1);
      await expect(getInvitationForAcceptance(firstToken)).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('convite novo sobre convite pendente de outro escopo', () => {
    const EMAIL = 'disputado@exemplo.test';
    // O gestor não vê todos os clientes: recebe a resposta neutra, que não revela
    // se há convite de outro escopo (B-02). O client_admin não convida (403).
    const BLOCKED = {
      email: [
        'Não foi possível convidar este e-mail. Peça a um administrador da agência para conferir.',
      ],
    };

    async function scenario() {
      const clientA = await createClient({ name: 'Cliente A' });
      const clientB = await createClient({ name: 'Cliente B' });
      const owner = await createUser({ role: RoleName.Owner });
      const clientAdminA = await createUser({ role: RoleName.ClientAdmin, clients: [clientA] });
      const gestorA = await createUser({ role: RoleName.Gestor, clients: [clientA] });
      return { clientA, clientB, owner, clientAdminA, gestorA };
    }

    it('client_admin e gestor de A não derrubam o convite da agência nem o do cliente B', async () => {
      const { clientA, clientB, owner, clientAdminA, gestorA } = await scenario();
      const agency = await createInvitation({
        email: EMAIL,
        role: RoleName.Gestor,
        invitedBy: owner.id,
      });
      const otherEmail = 'outro-cliente@exemplo.test';
      const fromB = await createInvitation({
        email: otherEmail,
        role: RoleName.ClientViewer,
        type: UserType.Client,
        clientId: clientB.id,
      });

      const gestorCtx = await contextFor(gestorA);
      const clientAdminCtx = await contextFor(clientAdminA);
      for (const email of [EMAIL, otherEmail]) {
        expect(
          await fieldErrors(
            inviteUser(gestorCtx, { email, role: RoleName.ClientViewer, clientUlid: clientA.ulid }),
          ),
        ).toEqual(BLOCKED);
        await expect(
          inviteUser(clientAdminCtx, {
            email,
            role: RoleName.ClientViewer,
            clientUlid: clientA.ulid,
          }),
        ).rejects.toBeInstanceOf(ForbiddenError);
      }

      const rows = await getDb().select().from(invitations);
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => row.revokedAt === null)).toBe(true);
      expect(mailsTo(EMAIL)).toHaveLength(0);

      // Os links originais continuam valendo, com o papel dado por quem convidou.
      expect((await getInvitationForAcceptance(fromB.token)).clientName).toBe('Cliente B');
      const accepted = await acceptInvitation(agency.token, {
        name: 'Convidada',
        password: PASSWORD,
        passwordConfirmation: PASSWORD,
      });
      expect(accepted.user).toMatchObject({ type: UserType.Agency, role: RoleName.Gestor });
    });

    it('convite de papel de agência com o cliente A, feito pelo owner: client_admin e gestor de A não o trocam', async () => {
      const { clientA, owner, clientAdminA, gestorA } = await scenario();
      await inviteUser(await contextFor(owner), {
        email: EMAIL,
        role: RoleName.Gestor,
        clientUlid: clientA.ulid,
      });
      const originalToken = tokenFromMail(EMAIL);

      const gestorCtx = await contextFor(gestorA);
      const clientAdminCtx = await contextFor(clientAdminA);
      for (const role of [RoleName.ClientViewer, RoleName.ClientAdmin]) {
        expect(
          await fieldErrors(
            inviteUser(gestorCtx, { email: EMAIL, role, clientUlid: clientA.ulid }),
          ),
        ).toEqual(BLOCKED);
        await expect(
          inviteUser(clientAdminCtx, { email: EMAIL, role, clientUlid: clientA.ulid }),
        ).rejects.toBeInstanceOf(ForbiddenError);
      }

      const rows = await getDb().select().from(invitations).where(eq(invitations.email, EMAIL));
      expect(rows).toEqual([
        expect.objectContaining({ role: RoleName.Gestor, clientId: clientA.id, revokedAt: null }),
      ]);
      expect(mailsTo(EMAIL)).toHaveLength(1);

      // O link do owner continua valendo, com o papel e o vínculo que ele deu.
      const accepted = await acceptInvitation(originalToken, {
        name: 'Futura Gestora',
        password: PASSWORD,
        passwordConfirmation: PASSWORD,
      });
      expect(accepted.user).toMatchObject({ type: UserType.Agency, role: RoleName.Gestor });
      expect(
        await getDb().select().from(clientUser).where(eq(clientUser.userId, accepted.user.id)),
      ).toEqual([expect.objectContaining({ clientId: clientA.id, role: RoleName.Gestor })]);
    });

    it('gestor de A reconvida sobre convite pendente do próprio A: revoga e cria o novo', async () => {
      const { clientA, gestorA } = await scenario();
      const previous = await createInvitation({
        email: EMAIL,
        role: RoleName.ClientViewer,
        type: UserType.Client,
        clientId: clientA.id,
      });
      await inviteUser(await contextFor(gestorA), {
        email: EMAIL,
        role: RoleName.ClientAdmin,
        clientUlid: clientA.ulid,
      });
      const rows = await getDb().select().from(invitations).where(eq(invitations.email, EMAIL));
      expect(rows).toHaveLength(2);
      const old = rows.find((row) => row.id === previous.invitation.id);
      expect(old?.revokedAt).toBeInstanceOf(Date);
      expect(rows.filter((row) => row.revokedAt === null)).toEqual([
        expect.objectContaining({ role: RoleName.ClientAdmin, clientId: clientA.id }),
      ]);
      await expect(getInvitationForAcceptance(previous.token)).rejects.toBeInstanceOf(
        NotFoundError,
      );
    });

    it('convite vencido da agência não bloqueia o gestor e fica intocado', async () => {
      const { clientA, gestorA } = await scenario();
      const expired = await createInvitation({ email: EMAIL, state: 'expired' });
      await inviteUser(await contextFor(gestorA), {
        email: EMAIL,
        role: RoleName.ClientViewer,
        clientUlid: clientA.ulid,
      });
      const rows = await getDb().select().from(invitations).where(eq(invitations.email, EMAIL));
      expect(rows).toHaveLength(2);
      const untouched = rows.find((row) => row.id === expired.invitation.id);
      expect(untouched?.revokedAt).toBeNull();
      expect(mailsTo(EMAIL)).toHaveLength(1);
    });

    it('owner revoga qualquer pendente do e-mail, inclusive vencido (AUTH-025)', async () => {
      const { clientB, owner } = await scenario();
      const expired = await createInvitation({ email: EMAIL, state: 'expired' });
      const fromB = await createInvitation({
        email: EMAIL,
        role: RoleName.ClientViewer,
        type: UserType.Client,
        clientId: clientB.id,
      });
      await inviteUser(await contextFor(owner), { email: EMAIL, role: RoleName.Criador });
      const rows = await getDb().select().from(invitations).where(eq(invitations.email, EMAIL));
      const revokedIds = rows.filter((row) => row.revokedAt !== null).map((row) => row.id);
      expect(revokedIds.sort()).toEqual([expired.invitation.id, fromB.invitation.id].sort());
      expect(rows.filter((row) => row.revokedAt === null)).toHaveLength(1);
    });

    it('dois convites simultâneos para o mesmo e-mail deixam um só pendente', async () => {
      const { owner } = await scenario();
      const ctx = await contextFor(owner);
      await Promise.all([
        inviteUser(ctx, { email: EMAIL, role: RoleName.Gestor }),
        inviteUser(ctx, { email: EMAIL, role: RoleName.Criador }),
      ]);
      const rows = await getDb().select().from(invitations).where(eq(invitations.email, EMAIL));
      expect(rows).toHaveLength(2);
      expect(rows.filter((row) => row.revokedAt === null)).toHaveLength(1);
    });
  });

  describe('aceitar', () => {
    it('convite da agência: cria usuário de agência com o papel, sem vínculo, e já entra', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      await inviteUser(await contextFor(owner), {
        name: 'Gil',
        email: 'gil@agencia.test',
        role: RoleName.Gestor,
      });
      const token = tokenFromMail('gil@agencia.test');

      const view = await getInvitationForAcceptance(token);
      expect(view).toMatchObject({
        email: 'gil@agencia.test',
        name: 'Gil',
        role: RoleName.Gestor,
        roleLabel: 'Gestor de contas',
        clientName: null,
      });

      const result = await acceptInvitation(
        token,
        {
          name: '  Gil Souza ',
          password: PASSWORD,
          passwordConfirmation: PASSWORD,
          email: 'outro@hacker.test',
        },
        TEST_META,
      );
      expect(result.redirectTo).toBe('/painel');
      expect((await validateSessionToken(result.token)).status).toBe('active');

      const [user] = await getDb().select().from(users).where(eq(users.id, result.user.id));
      expect(user).toMatchObject({
        name: 'Gil Souza',
        email: 'gil@agencia.test',
        type: UserType.Agency,
        role: RoleName.Gestor,
        timezone: 'America/Sao_Paulo',
        locale: 'pt_BR',
        isActive: true,
        emailVerifiedAt: null,
        lastLoginAt: null,
      });
      expect(await verifyPassword(user?.password ?? '', PASSWORD)).toBe(true);
      expect(
        await getDb().select().from(clientUser).where(eq(clientUser.userId, result.user.id)),
      ).toHaveLength(0);

      const [invitation] = await getDb().select().from(invitations);
      expect(invitation?.acceptedAt).toBeInstanceOf(Date);
      expect(invitation?.acceptedUserId).toBe(result.user.id);

      const [audit] = await getDb()
        .select()
        .from(activityLog)
        .where(and(eq(activityLog.subjectId, result.user.id), eq(activityLog.event, 'created')));
      expect(audit).toMatchObject({ logName: 'User', subjectType: 'user', causerId: null });
      expect(audit?.properties).toEqual({
        attributes: {
          name: 'Gil Souza',
          email: 'gil@agencia.test',
          type: 'agency',
          is_active: true,
          timezone: 'America/Sao_Paulo',
          locale: 'pt_BR',
        },
      });

      // Uso único.
      await expect(
        acceptInvitation(token, { name: 'X', password: PASSWORD, passwordConfirmation: PASSWORD }),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('convite de cliente: usuário do tipo cliente, vínculo com o papel e fuso do cliente', async () => {
      const client = await createClient({ name: 'Acme', timezone: 'America/Manaus' });
      const { token } = await createInvitation({
        email: 'aprovador@acme.test',
        role: RoleName.ClientAdmin,
        type: UserType.Client,
        clientId: client.id,
      });
      expect((await getInvitationForAcceptance(token)).clientName).toBe('Acme');

      const result = await acceptInvitation(token, {
        name: 'Aprovador',
        password: PASSWORD,
        passwordConfirmation: PASSWORD,
      });
      expect(result.redirectTo).toBe('/portal');
      expect(result.user).toMatchObject({
        type: UserType.Client,
        role: RoleName.ClientAdmin,
        timezone: 'America/Manaus',
      });
      const links = await getDb()
        .select()
        .from(clientUser)
        .where(eq(clientUser.userId, result.user.id));
      expect(links).toEqual([
        expect.objectContaining({
          clientId: client.id,
          role: RoleName.ClientAdmin,
          isPrimaryContact: false,
        }),
      ]);
    });

    it('convite de cliente arquivado continua utilizável: tela sem o nome do cliente, fuso da agência, vínculo criado e nada no alcance (AUTH-211)', async () => {
      const client = await createClient({ name: 'Acme', timezone: 'America/Manaus' });
      const { token } = await createInvitation({
        email: 'aprovador@acme.test',
        role: RoleName.ClientAdmin,
        type: UserType.Client,
        clientId: client.id,
      });
      await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, client.id));

      // A tela troca o cliente pelo nome da agência (clientName nulo; AUTH-200).
      expect((await getInvitationForAcceptance(token)).clientName).toBeNull();

      const result = await acceptInvitation(token, {
        name: 'Aprovador',
        password: PASSWORD,
        passwordConfirmation: PASSWORD,
      });
      expect(result.redirectTo).toBe('/portal');
      expect(result.user).toMatchObject({
        type: UserType.Client,
        role: RoleName.ClientAdmin,
        timezone: 'America/Sao_Paulo',
      });
      expect(
        await getDb().select().from(clientUser).where(eq(clientUser.userId, result.user.id)),
      ).toEqual([expect.objectContaining({ clientId: client.id, role: RoleName.ClientAdmin })]);
      const [user] = await getDb().select().from(users).where(eq(users.id, result.user.id));
      expect((await contextFor(user as NonNullable<typeof user>)).accessibleClientIds).toEqual([]);
    });

    it('quem convidou foi desativado depois: o convite continua valendo até vencer e guarda invited_by (AUTH-314)', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      const admin = await createUser({ role: RoleName.Admin });
      await inviteUser(await contextFor(admin), {
        name: 'Gil',
        email: 'gil@agencia.test',
        role: RoleName.Criador,
      });
      const token = tokenFromMail('gil@agencia.test');

      await toggleUserActive(await contextFor(owner), admin.ulid, { active: false });
      const [inactive] = await getDb().select().from(users).where(eq(users.id, admin.id));
      expect(inactive?.isActive).toBe(false);

      const [pending] = await getDb().select().from(invitations);
      expect(pending).toMatchObject({ invitedBy: admin.id, revokedAt: null, acceptedAt: null });
      expect(await getInvitationForAcceptance(token)).toMatchObject({ email: 'gil@agencia.test' });

      const result = await acceptInvitation(token, {
        name: 'Gil',
        password: PASSWORD,
        passwordConfirmation: PASSWORD,
      });
      expect(result.user).toMatchObject({ role: RoleName.Criador, type: UserType.Agency });
      const [accepted] = await getDb().select().from(invitations);
      expect(accepted).toMatchObject({ invitedBy: admin.id, acceptedUserId: result.user.id });
    });

    it('validade do e-mail de convite: no fuso do cliente do convite; sem cliente, no da agência, não no de quem convida (AUTH-198)', async () => {
      const owner = await createUser({ role: RoleName.Owner, timezone: 'Europe/Lisbon' });
      const client = await createClient({ name: 'Acme', timezone: 'America/Manaus' });
      const ctx = await contextFor(owner);

      await inviteUser(ctx, {
        email: 'c@cliente.test',
        role: RoleName.ClientAdmin,
        clientUlid: client.ulid,
      });
      await inviteUser(ctx, { email: 'a@agencia.test', role: RoleName.Gestor });

      const rows = await getDb().select().from(invitations);
      const expiresOf = (email: string) => {
        const row = rows.find((invitation) => invitation.email === email);
        if (row === undefined) throw new Error(`sem convite para ${email}`);
        return row.expiresAt;
      };
      const clientMail = mailsTo('c@cliente.test')[0]?.text ?? '';
      const agencyMail = mailsTo('a@agencia.test')[0]?.text ?? '';
      const clientExpiry = expiresOf('c@cliente.test');
      const agencyExpiry = expiresOf('a@agencia.test');

      expect(clientMail).toContain(`vale até ${formatDateTime(clientExpiry, 'America/Manaus')}`);
      expect(clientMail).not.toContain(formatDateTime(clientExpiry, 'America/Sao_Paulo'));
      expect(agencyMail).toContain(`vale até ${formatDateTime(agencyExpiry, 'America/Sao_Paulo')}`);
      expect(agencyMail).not.toContain(formatDateTime(agencyExpiry, 'Europe/Lisbon'));
    });

    it('convite vencido, revogado, aceito ou inexistente responde 404', async () => {
      const expired = await createInvitation({ state: 'expired' });
      const accepted = await createInvitation({ state: 'accepted' });
      const revoked = await createInvitation({ revokedAt: new Date() });
      const input = { name: 'X', password: PASSWORD, passwordConfirmation: PASSWORD };
      for (const token of [expired.token, accepted.token, revoked.token, 'a'.repeat(64), 'curto']) {
        await expect(getInvitationForAcceptance(token)).rejects.toBeInstanceOf(NotFoundError);
        const error = await acceptInvitation(token, input).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(NotFoundError);
        expect((error as NotFoundError).status).toBe(404);
      }
      expect(await getDb().select().from(users)).toHaveLength(0);
    });

    it('valida nome e senha com as mensagens do Laravel', async () => {
      const { token } = await createInvitation();
      expect(
        await fieldErrors(
          acceptInvitation(token, { name: ' ', password: '', passwordConfirmation: '' }),
        ),
      ).toEqual({ name: ['Informe seu nome.'], password: ['Escolha uma senha.'] });
      expect(
        await fieldErrors(
          acceptInvitation(token, {
            name: 'Ok',
            password: PASSWORD,
            passwordConfirmation: 'outra-coisa-1',
          }),
        ),
      ).toEqual({ password: ['A confirmação da senha não confere.'] });
      const [invitation] = await getDb().select().from(invitations);
      expect(invitation && isInvitationUsable(invitation)).toBe(true);
    });

    it('e-mail que ganhou conta depois do convite: mensagem acionável, nada é gravado', async () => {
      const { token } = await createInvitation({ email: 'dupla@agencia.test' });
      await createUser({ role: RoleName.Gestor, email: 'Dupla@Agencia.test' });
      expect(
        await fieldErrors(
          acceptInvitation(token, {
            name: 'X',
            password: PASSWORD,
            passwordConfirmation: PASSWORD,
          }),
        ),
      ).toEqual({
        _form: [
          'Já existe uma conta com este e-mail. Entre pela tela de login ou use "Esqueci a senha" se não lembrar a senha.',
        ],
      });
      const pending = await getDb()
        .select()
        .from(invitations)
        .where(isNull(invitations.acceptedAt));
      expect(pending).toHaveLength(1);
    });
  });

  describe('cancelar', () => {
    it('owner cancela convite pendente; o link deixa de funcionar; cancelar de novo é recusado', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      const ctx = await contextFor(owner);
      const { invitation, token } = await createInvitation({ email: 'cancela@agencia.test' });
      expect(await revokeInvitation(ctx, invitation.ulid)).toEqual({
        message: 'Convite de cancela@agencia.test cancelado. O link deixou de funcionar.',
      });
      await expect(getInvitationForAcceptance(token)).rejects.toBeInstanceOf(NotFoundError);
      const again = await revokeInvitation(ctx, invitation.ulid).catch((e: unknown) => e);
      expect(again).toBeInstanceOf(DomainError);
      expect((again as DomainError).code).toBe('invitation_not_pending');
      await expect(revokeInvitation(ctx, 'nao-e-ulid')).rejects.toBeInstanceOf(NotFoundError);
    });

    it('gestor não cancela convite da agência nem de cliente alheio', async () => {
      const mine = await createClient();
      const other = await createClient();
      const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
      const ctx = await contextFor(gestor);
      const agency = await createInvitation();
      const foreign = await createInvitation({
        role: RoleName.ClientViewer,
        type: UserType.Client,
        clientId: other.id,
      });
      const own = await createInvitation({
        role: RoleName.ClientViewer,
        type: UserType.Client,
        clientId: mine.id,
      });
      await expect(revokeInvitation(ctx, agency.invitation.ulid)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await expect(revokeInvitation(ctx, foreign.invitation.ulid)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await revokeInvitation(ctx, own.invitation.ulid);
    });

    it('client_admin e gestor do cliente não cancelam convite de papel de agência com o cliente; owner e admin cancelam', async () => {
      const mine = await createClient();
      const owner = await createUser({ role: RoleName.Owner });
      const admin = await createUser({ role: RoleName.Admin });
      const clientAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [mine] });
      const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
      const ownerCtx = await contextFor(owner);
      const asGestor = await inviteUser(ownerCtx, {
        email: 'futuro-gestor@a.test',
        role: RoleName.Gestor,
        clientUlid: mine.ulid,
      });
      const asAdmin = await inviteUser(ownerCtx, {
        email: 'futuro-admin@a.test',
        role: RoleName.Admin,
        clientUlid: mine.ulid,
      });

      for (const actor of [clientAdmin, gestor]) {
        const ctx = await contextFor(actor);
        for (const { invitation } of [asGestor, asAdmin]) {
          await expect(revokeInvitation(ctx, invitation.ulid)).rejects.toBeInstanceOf(
            ForbiddenError,
          );
        }
      }
      const pending = await getDb().select().from(invitations).where(isNull(invitations.revokedAt));
      expect(pending).toHaveLength(2);
      expect(await getInvitationForAcceptance(tokenFromMail('futuro-gestor@a.test'))).toBeTruthy();

      await revokeInvitation(await contextFor(admin), asGestor.invitation.ulid);
      await revokeInvitation(ownerCtx, asAdmin.invitation.ulid);
      expect(
        await getDb().select().from(invitations).where(isNull(invitations.revokedAt)),
      ).toHaveLength(0);
    });
  });

  describe('convite com módulos (ESPEC-FASE-5, P-D10; trilha P2)', () => {
    async function invitationOf(email: string) {
      const [row] = await getDb()
        .select()
        .from(invitations)
        .where(and(eq(invitations.email, email), isNull(invitations.revokedAt)));
      if (row === undefined) throw new Error(`sem convite para ${email}`);
      return row;
    }

    it('owner escolhe os módulos: o convite guarda a lista (com a ordem do catálogo) e o aceite copia para o usuário', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      await inviteUser(await contextFor(owner), {
        email: 'foto@agencia.test',
        role: RoleName.Gestor,
        modulesMode: 'custom',
        modules: [AppModule.Galerias, AppModule.Clientes],
      });
      expect((await invitationOf('foto@agencia.test')).modules).toEqual([
        AppModule.Clientes,
        AppModule.Galerias,
      ]);

      const result = await acceptInvitation(
        tokenFromMail('foto@agencia.test'),
        { name: 'Foto', password: PASSWORD, passwordConfirmation: PASSWORD },
        TEST_META,
      );
      const [user] = await getDb().select().from(users).where(eq(users.id, result.user.id));
      expect(user?.modules).toEqual([AppModule.Clientes, AppModule.Galerias]);
    });

    it('padrão "todos": quem tem o teto inteiro grava nulo; o aceite cria o usuário com nulo', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      await inviteUser(await contextFor(owner), {
        email: 'todos@agencia.test',
        role: RoleName.Criador,
      });
      expect((await invitationOf('todos@agencia.test')).modules).toBeNull();
      const result = await acceptInvitation(
        tokenFromMail('todos@agencia.test'),
        { name: 'Todos', password: PASSWORD, passwordConfirmation: PASSWORD },
        TEST_META,
      );
      const [user] = await getDb().select().from(users).where(eq(users.id, result.user.id));
      expect(user?.modules).toBeNull();
    });

    it('autor sem Financeiro: o padrão é o teto do papel ∩ os módulos dele; escolher Financeiro é recusado no campo', async () => {
      const admin = await createUser({
        role: RoleName.Admin,
        modules: AppModule.values.filter((m) => m !== AppModule.Financeiro),
      });
      const ctx = await contextFor(admin);

      await inviteUser(ctx, { email: 'restrito@agencia.test', role: RoleName.Gestor });
      expect((await invitationOf('restrito@agencia.test')).modules).toEqual(
        moduleCeiling(UserType.Agency, RoleName.Gestor).filter((m) => m !== AppModule.Financeiro),
      );

      const errors = await fieldErrors(
        inviteUser(ctx, {
          email: 'fin@agencia.test',
          role: RoleName.Gestor,
          modulesMode: 'custom',
          modules: [AppModule.Clientes, AppModule.Financeiro],
        }),
      );
      expect(errors.modules).toEqual([
        'Você não tem o módulo Financeiro: só quem tem pode dar ou tirar. Peça ao proprietário.',
      ]);
      const empty = await fieldErrors(
        inviteUser(ctx, {
          email: 'vazio@agencia.test',
          role: RoleName.Gestor,
          modulesMode: 'custom',
          modules: [],
        }),
      );
      expect(empty.modules).toEqual([
        'Escolha pelo menos um módulo, ou marque "Todos os módulos que o papel permite".',
      ]);
    });

    it('convite de proprietário nasce sempre com nulo, mesmo com caixas escolhidas (P-D8)', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      await inviteUser(await contextFor(owner), {
        email: 'dona@agencia.test',
        role: RoleName.Owner,
        modulesMode: 'custom',
        modules: [AppModule.Clientes],
      });
      expect((await invitationOf('dona@agencia.test')).modules).toBeNull();
    });

    it('gestor convida pessoa do cliente sem escolher caixas: recebe o teto do papel no portal ∩ os módulos do gestor', async () => {
      const client = await createClient();
      const gestor = await createUser({
        role: RoleName.Gestor,
        clients: [client],
        modules: [AppModule.Clientes, AppModule.Conteudo, AppModule.Aprovacoes],
      });
      await inviteUser(await contextFor(gestor), {
        email: 'aprova@cliente.test',
        role: RoleName.ClientAdmin,
        clientUlid: client.ulid,
        modulesMode: 'custom',
        modules: [AppModule.Galerias],
      });
      expect((await invitationOf('aprova@cliente.test')).modules).toEqual([
        AppModule.Conteudo,
        AppModule.Aprovacoes,
      ]);
      expect(inviteFormOptions(await contextFor(gestor), { clientId: client.id }).modules).toEqual({
        canChoose: false,
        byRole: {},
        note: 'A pessoa recebe os módulos do portal que o papel permite. Quem cuida da equipe pode ajustar depois.',
      });
    });

    it('reenviar mantém a lista do convite', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      const ctx = await contextFor(owner);
      await inviteUser(ctx, {
        email: 'reenvio@agencia.test',
        role: RoleName.Criador,
        modulesMode: 'custom',
        modules: [AppModule.Conteudo],
      });
      const first = await invitationOf('reenvio@agencia.test');

      await resendInvitation(ctx, first.ulid);

      const second = await invitationOf('reenvio@agencia.test');
      expect(second.id).not.toBe(first.id);
      expect(second.modules).toEqual([AppModule.Conteudo]);
    });

    it('formulário de convite do owner: caixas por papel com o padrão marcado, sem o papel de proprietário', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      const options = inviteFormOptions(await contextFor(owner), 'agency').modules;
      expect(options.canChoose).toBe(true);
      expect(Object.keys(options.byRole)).toEqual([
        RoleName.Admin,
        RoleName.Gestor,
        RoleName.Criador,
      ]);
      const gestor = options.byRole[RoleName.Gestor];
      expect(gestor?.coversRole).toBe(true);
      expect(gestor?.rows.find((r) => r.key === AppModule.Configuracoes)).toMatchObject({
        checked: false,
        state: 'fora-do-papel',
      });
      expect(gestor?.rows.find((r) => r.key === AppModule.Financeiro)).toMatchObject({
        checked: true,
        state: 'livre',
      });
    });
  });
});
