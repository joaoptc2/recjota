import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import {
  createClientAction,
  removeClientLogoAction,
  saveClientSettingsAction,
  updateClientAction,
} from '@/server/modules/clients/form-actions';
import { saveAgencyBrandingAction } from '@/server/modules/settings/form-actions';
import {
  changeUserRoleAction,
  inviteUserAction,
  linkUserToClientAction,
  resendInvitationAction,
  unlinkUserFromClientAction,
} from '@/server/modules/users/form-actions';
import { RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createInvitation, createUser } from '../../helpers/factories';
import { useInlineMail } from '../../helpers/mail';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

function form(fields: Record<string, string | Blob>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    data.set(key, value);
  }
  return data;
}

async function signIn(userId: number) {
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

describe('funções para Server Actions (clientes, configurações e equipe)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('convite pela Server Action: client_admin recebe 403 com ou sem conta no e-mail (o portal não tem tela de convite, B-02)', async () => {
    const client = await createClient({ name: 'Acme' });
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await createUser({ role: RoleName.Owner, email: 'owner@agencia.test' });
    await signIn(approver.id);
    for (const email of ['owner@agencia.test', 'ninguem@nada.test']) {
      expect(
        await inviteUserAction(form({ email, role: 'client_viewer', clientUlid: client.ulid })),
        email,
      ).toMatchObject({ ok: false, status: 403 });
    }
  });

  it('sem sessão, todas mandam para o login', async () => {
    await expectRedirect(createClientAction(form({ name: 'X' })), '/entrar');
    await expectRedirect(saveAgencyBrandingAction(form({})), '/entrar');
    await expectRedirect(removeClientLogoAction('01ARZ3NDEKTSV4RRFFQ69G5FAV'), '/entrar');
  });

  it('cadastro leva à página do cliente com o aviso; erro devolve os valores digitados', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const ok = await createClientAction(
      form({ name: 'Acme', timezone: 'America/Sao_Paulo', status: 'active' }),
    );
    expect(ok.ok).toBe(true);
    expect(ok.ok && ok.redirectTo).toMatch(
      /^\/painel\/clientes\/[0-9A-HJKMNP-TV-Z]{26}\?aviso=cliente-criado$/,
    );

    const failed = await createClientAction(
      form({ name: '', timezone: 'America/Sao_Paulo', status: 'active', notes: 'oi' }),
    );
    expect(failed).toMatchObject({
      ok: false,
      status: 422,
      errors: { name: ['Informe o nome do cliente.'] },
      values: { name: '', notes: 'oi', timezone: 'America/Sao_Paulo', status: 'active' },
    });
  });

  it('edição, configuração e logo devolvem a mensagem ou o erro do campo; 403 vira resultado, não exceção', async () => {
    const client = await createClient({ name: 'Acme' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    expect(
      await updateClientAction(
        client.ulid,
        form({ name: 'Acme Café', timezone: 'America/Sao_Paulo', status: 'active' }),
      ),
    ).toEqual({ ok: true, message: 'Dados do cliente salvos.' });
    expect(
      await saveClientSettingsAction(
        client.ulid,
        form({ approvalRequired: 'on', approvalDeadlineHours: '12' }),
      ),
    ).toMatchObject({ ok: true });

    const other = await createClient();
    expect(
      await updateClientAction(
        other.ulid,
        form({ name: 'Invasão', timezone: 'America/Sao_Paulo', status: 'active' }),
      ),
    ).toMatchObject({ ok: false, status: 403 });
  });

  it('branding: sucesso devolve os valores gravados; equipe: papel, acesso e reenvio', async () => {
    const client = await createClient({ name: 'Acme' });
    const owner = await createUser({ role: RoleName.Owner });
    const criador = await createUser({ role: RoleName.Criador, name: 'Carla' });
    const { invitation } = await createInvitation({ email: 'novo@x.test' });
    await signIn(owner.id);

    expect(
      await saveAgencyBrandingAction(
        form({ agencyName: ' Nova ', supportEmail: 'A@B.TEST', primaryColor: '#abcdef' }),
      ),
    ).toEqual({
      ok: true,
      message: 'Dados da agência salvos. O nome e a cor valem a partir da próxima página aberta.',
      data: { agencyName: 'Nova', supportEmail: 'a@b.test', primaryColor: '#ABCDEF' },
    });
    expect(await saveAgencyBrandingAction(form({ agencyName: 'Nova' }))).toMatchObject({
      ok: false,
      values: { agencyName: 'Nova', supportEmail: '', primaryColor: '' },
    });

    expect(await changeUserRoleAction(criador.ulid, form({ role: 'gestor' }))).toEqual({
      ok: true,
      message: 'Carla agora é Gestor de contas.',
      data: { reviewHref: null },
    });
    expect(await linkUserToClientAction(client.ulid, form({ userUlid: criador.ulid }))).toEqual({
      ok: true,
      message: 'Carla agora tem acesso a Acme.',
    });
    expect(await unlinkUserFromClientAction(client.ulid, criador.ulid)).toEqual({
      ok: true,
      message: 'Carla não tem mais acesso a Acme.',
    });
    expect(await resendInvitationAction(invitation.ulid)).toMatchObject({ ok: true });
    expect(await resendInvitationAction(invitation.ulid)).toMatchObject({ ok: false, status: 409 });
  });
});
