import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashSessionToken, SESSION_COOKIE, validateSessionToken } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { invitations, sessions, users } from '@/server/db/schema';
import { firstAccessKey } from '@/server/modules/users/first-access-key';
import {
  acceptInvitationAction,
  createFirstOwnerAction,
  inviteUserAction,
  loginAction,
  logoutAction,
  requestPasswordResetAction,
  resetPasswordAction,
  revokeInvitationAction,
  toggleUserActiveAction,
} from '@/server/modules/users/form-actions';
import { RoleName } from '@/shared/enums';
import { FOCUS_AFTER_LOGIN_COOKIE } from '@/shared/focus-after-login';
import { resetDb, resetRedis } from '../../helpers/db';
import { createInvitation, createUser, FACTORY_PASSWORD } from '../../helpers/factories';
import { useInlineMail } from '../../helpers/mail';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    data.set(key, value);
  }
  return data;
}

describe('funções para Server Actions (usuários)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('loginAction grava o cookie httpOnly com o token da sessão e devolve o destino', async () => {
    const user = await createUser({ role: RoleName.Gestor, email: 'g@agencia.test' });
    const result = await loginAction(
      form({ email: 'g@agencia.test', password: FACTORY_PASSWORD, voltar: '/painel/clientes' }),
    );
    expect(result).toEqual({ ok: true, redirectTo: '/painel/clientes' });
    const cookie = fakeRequest.cookies.get(SESSION_COOKIE);
    expect(cookie?.options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' });
    expect(cookie?.options.expires).toBeInstanceOf(Date);
    const [row] = await getDb().select().from(sessions);
    expect(row?.userId).toBe(user.id);
    expect(row?.tokenHash).toBe(hashSessionToken(cookie?.value ?? ''));
    expect(row?.ip).toBe('203.0.113.10');
  });

  it('loginAction com erro devolve os campos e o e-mail digitado, nunca a senha', async () => {
    const result = await loginAction(form({ email: ' x@agencia.test ', password: 'errada' }));
    expect(result).toMatchObject({
      ok: false,
      status: 422,
      errors: { email: ['E-mail ou senha incorretos.'] },
      values: { email: 'x@agencia.test' },
    });
    expect(JSON.stringify(result)).not.toContain('errada');
    expect(fakeRequest.cookies.has(SESSION_COOKIE)).toBe(false);
  });

  it('teto de 20 requisições de login por minuto por IP (429)', async () => {
    for (let i = 0; i < 20; i++) {
      await loginAction(form({ email: `n${i}@agencia.test`, password: 'x' }));
    }
    const blocked = await loginAction(form({ email: 'n@agencia.test', password: 'x' }));
    expect(blocked).toMatchObject({ ok: false, status: 429 });
    expect(blocked.ok === false && blocked.message).toMatch(/^Muitas tentativas em pouco tempo/);
    // Outro IP passa.
    resetFakeRequest({ headers: { 'x-forwarded-for': '198.51.100.20' } });
    const other = await loginAction(form({ email: 'n@agencia.test', password: 'x' }));
    expect(other).toMatchObject({ ok: false, status: 422 });
  });

  it('logoutAction apaga a sessão e o cookie', async () => {
    await createUser({ role: RoleName.Gestor, email: 'g@agencia.test' });
    await loginAction(form({ email: 'g@agencia.test', password: FACTORY_PASSWORD }));
    const token = fakeRequest.cookies.get(SESSION_COOKIE)?.value ?? '';
    expect(await logoutAction()).toEqual({ ok: true, redirectTo: '/entrar' });
    expect(fakeRequest.cookies.has(SESSION_COOKIE)).toBe(false);
    expect((await validateSessionToken(token)).status).toBe('none');
  });

  it('esqueci a senha: 5 por minuto por IP, sempre a mesma mensagem até lá', async () => {
    for (let i = 0; i < 5; i++) {
      expect(await requestPasswordResetAction(form({ email: `p${i}@agencia.test` }))).toEqual({
        ok: true,
        message: 'Se este e-mail estiver cadastrado, enviamos um link para redefinir a senha.',
      });
    }
    expect(await requestPasswordResetAction(form({ email: 'p@agencia.test' }))).toMatchObject({
      ok: false,
      status: 429,
    });
  });

  it('redefinir, aceitar convite e primeiro acesso: 5 por minuto por IP, cada rota com o seu contador, separado do login e do esqueci a senha (AUTH-095)', async () => {
    const reset = () =>
      resetPasswordAction(
        form({
          token: 'z'.repeat(64),
          email: 'ana@agencia.test',
          password: 'senha-nova-123',
          passwordConfirmation: 'senha-nova-123',
        }),
      );
    const accept = () =>
      acceptInvitationAction(
        'b'.repeat(64),
        form({ name: 'X', password: 'senha-123-ok', passwordConfirmation: 'senha-123-ok' }),
      );
    const firstAccess = () =>
      createFirstOwnerAction(
        form({
          name: 'Intruso',
          email: 'intruso@exemplo.test',
          password: 'senha-longa-1',
          passwordConfirmation: 'senha-longa-1',
          chave: 'chave-errada',
        }),
      );
    // O login e o esqueci a senha gastam os próprios contadores (no Laravel, o
    // `throttle` sem nome somava tudo no mesmo contador por IP).
    for (let i = 0; i < 5; i++) {
      await loginAction(form({ email: `n${i}@agencia.test`, password: 'x' }));
      await requestPasswordResetAction(form({ email: `p${i}@agencia.test` }));
    }
    for (const [name, call, refused] of [
      ['redefinir', reset, 422],
      ['aceitar convite', accept, 404],
      ['primeiro acesso', firstAccess, 404],
    ] as const) {
      for (let i = 0; i < 5; i++) {
        expect(await call(), `${name} ${i + 1}`).toMatchObject({ ok: false, status: refused });
      }
      const blocked = await call();
      expect(blocked, `${name} 6ª`).toMatchObject({ ok: false, status: 429 });
      expect(blocked.ok === false && blocked.message, name).toMatch(
        /^Muitas tentativas em pouco tempo/,
      );
    }
    // Outro IP tem os próprios contadores.
    resetFakeRequest({ headers: { 'x-forwarded-for': '198.51.100.20' } });
    expect(await reset()).toMatchObject({ ok: false, status: 422 });
    expect(await getDb().select().from(users)).toHaveLength(0);
  });

  it('aceite de convite pela ação já entra (cookie) e devolve a área', async () => {
    const { token } = await createInvitation({ email: 'novo@agencia.test', role: RoleName.Gestor });
    const result = await acceptInvitationAction(
      token,
      form({ name: 'Novo', password: 'senha-123-ok', passwordConfirmation: 'senha-123-ok' }),
    );
    expect(result).toEqual({ ok: true, redirectTo: '/painel' });
    expect(fakeRequest.cookies.has(SESSION_COOKIE)).toBe(true);
    const missing = await acceptInvitationAction('b'.repeat(64), form({ name: 'X' }));
    expect(missing).toMatchObject({ ok: false, status: 404 });
  });

  it('as três entradas (login, aceite de convite, primeiro acesso) gravam o aviso de foco com o destino: cookie curto, sem segredo, legível pelo navegador (§15)', async () => {
    const focusCookie = () => fakeRequest.cookies.get(FOCUS_AFTER_LOGIN_COOKIE);
    await createUser({ role: RoleName.Gestor, email: 'g@agencia.test' });
    await loginAction(
      form({ email: 'g@agencia.test', password: FACTORY_PASSWORD, voltar: '/painel/clientes' }),
    );
    expect(focusCookie()?.value).toBe('/painel/clientes');
    expect(focusCookie()?.options).toMatchObject({
      httpOnly: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 60,
    });

    resetFakeRequest();
    const failed = await loginAction(form({ email: 'g@agencia.test', password: 'errada' }));
    expect(failed.ok).toBe(false);
    expect(focusCookie()).toBeUndefined();

    resetFakeRequest();
    const { token } = await createInvitation({ email: 'novo@agencia.test', role: RoleName.Gestor });
    await acceptInvitationAction(
      token,
      form({ name: 'Novo', password: 'senha-123-ok', passwordConfirmation: 'senha-123-ok' }),
    );
    expect(focusCookie()?.value).toBe('/painel');

    await resetDb();
    resetFakeRequest();
    await createFirstOwnerAction(
      form({
        name: 'Ana',
        email: 'ana@agencia.test',
        password: 'senha-longa-1',
        passwordConfirmation: 'senha-longa-1',
        chave: firstAccessKey(),
      }),
    );
    expect(focusCookie()?.value).toBe('/painel');
  });

  it('ações autenticadas usam o usuário do cookie; sem sessão redirecionam para o login', async () => {
    await expectRedirect(inviteUserAction(form({ email: 'x@a.test', role: 'gestor' })), '/entrar');

    await createUser({ role: RoleName.Owner, email: 'dona@agencia.test' });
    const gestor = await createUser({ role: RoleName.Gestor, name: 'Gil' });
    await loginAction(form({ email: 'dona@agencia.test', password: FACTORY_PASSWORD }));

    expect(await inviteUserAction(form({ email: 'Convidado@A.test', role: 'criador' }))).toEqual({
      ok: true,
      message: 'Convite enviado para convidado@a.test. O link vale por 7 dias.',
      // O papel escolhido volta para continuar selecionado (AUTH-041).
      data: { role: 'criador' },
    });
    const invalid = await inviteUserAction(form({ email: '', role: 'nada' }));
    expect(invalid).toMatchObject({
      ok: false,
      errors: {
        email: ['Informe o e-mail de quem vai receber o convite.'],
        role: ['Escolha um papel válido.'],
      },
    });

    const [invitation] = await getDb().select().from(invitations);
    expect(await revokeInvitationAction(invitation?.ulid ?? '')).toMatchObject({ ok: true });
    expect(await toggleUserActiveAction(gestor.ulid, false)).toEqual({
      ok: true,
      message: 'Gil desativado(a). Ele(a) não consegue mais entrar; nada foi apagado.',
    });
    expect(await toggleUserActiveAction('01JZZZZZZZZZZZZZZZZZZZZZZZ', false)).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it('desativar/reativar pela ação: retornos e recusas com os textos do Laravel para o alerta do topo (AUTH-121, AUTH-122, TELAS-083)', async () => {
    await createUser({ role: RoleName.Owner, email: 'dona@agencia.test', name: 'Dona' });
    const otherOwner = await createUser({ role: RoleName.Owner, name: 'Outra Dona' });
    await createUser({ role: RoleName.Admin, email: 'admin@agencia.test' });
    const criador = await createUser({ role: RoleName.Criador, name: 'Carla Criadora' });

    await loginAction(form({ email: 'dona@agencia.test', password: FACTORY_PASSWORD }));
    expect(await toggleUserActiveAction(criador.ulid, false)).toEqual({
      ok: true,
      message: 'Carla Criadora desativado(a). Ele(a) não consegue mais entrar; nada foi apagado.',
    });
    // Página desatualizada (outra aba já desativou): "Desativar" de novo não reativa (revisão E4).
    expect(await toggleUserActiveAction(criador.ulid, false)).toEqual({
      ok: true,
      message: 'Carla Criadora já estava desativado(a). Nada mudou.',
    });
    expect(await toggleUserActiveAction(criador.ulid, true)).toEqual({
      ok: true,
      message: 'Carla Criadora reativado(a).',
    });
    expect(await toggleUserActiveAction(criador.ulid, 'sim')).toMatchObject({
      ok: false,
      status: 422,
      message:
        'Não deu para saber se era para ativar ou desativar. Atualize a página e tente de novo.',
    });
    const [me] = await getDb().select().from(users).where(eq(users.email, 'dona@agencia.test'));
    expect(await toggleUserActiveAction(me?.ulid ?? '', false)).toEqual({
      ok: false,
      message: 'Você não pode desativar a própria conta. Peça a outro administrador.',
      errors: {},
      status: 422,
    });

    resetFakeRequest();
    await loginAction(form({ email: 'admin@agencia.test', password: FACTORY_PASSWORD }));
    expect(await toggleUserActiveAction(otherOwner.ulid, false)).toEqual({
      ok: false,
      message: 'Só o proprietário da agência pode desativar outro proprietário.',
      errors: {},
      status: 403,
    });
  });

  it('convite com nome acima de 255 caracteres: erro no campo do nome, valores de volta, nada gravado (AUTH-327)', async () => {
    await createUser({ role: RoleName.Owner, email: 'dona@agencia.test' });
    await loginAction(form({ email: 'dona@agencia.test', password: FACTORY_PASSWORD }));
    const name = 'x'.repeat(256);
    expect(
      await inviteUserAction(form({ name, email: 'nova@agencia.test', role: 'criador' }), {
        scope: 'agency',
      }),
    ).toEqual({
      ok: false,
      message: 'Alguns campos precisam de correção. Revise os campos destacados e tente de novo.',
      errors: { name: ['O nome pode ter no máximo 255 caracteres. Abrevie e tente de novo.'] },
      values: { name, email: 'nova@agencia.test', role: 'criador' },
      status: 422,
    });
    expect(await getDb().select().from(invitations)).toEqual([]);
  });

  it('primeiro acesso sem a chave de instalação ou com chave errada: 404 sem criar nada', async () => {
    const fields = {
      name: 'Intruso',
      email: 'intruso@exemplo.test',
      password: 'senha-longa-1',
      passwordConfirmation: 'senha-longa-1',
    };
    for (const chave of [undefined, '', 'chave-errada', `${firstAccessKey()}x`]) {
      const data = form(chave === undefined ? fields : { ...fields, chave });
      const result = await createFirstOwnerAction(data);
      expect(result, String(chave)).toMatchObject({ ok: false, status: 404 });
    }
    expect(await getDb().select().from(users)).toHaveLength(0);
    expect(await getDb().select().from(sessions)).toHaveLength(0);
    expect(fakeRequest.cookies.has(SESSION_COOKIE)).toBe(false);
  });

  it('primeiro acesso pela ação: cria o owner, já entra e vai ao painel; depois responde 404', async () => {
    const fields = {
      name: 'Ana',
      email: 'ana@agencia.test',
      password: 'senha-longa-1',
      passwordConfirmation: 'senha-longa-1',
      chave: firstAccessKey(),
    };
    expect(await createFirstOwnerAction(form(fields))).toMatchObject({
      ok: true,
      redirectTo: '/painel',
    });
    const cookie = fakeRequest.cookies.get(SESSION_COOKIE);
    expect(cookie?.options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' });
    const validation = await validateSessionToken(cookie?.value ?? '');
    expect(validation).toMatchObject({
      status: 'active',
      user: { email: 'ana@agencia.test', role: 'owner' },
    });
    expect(await createFirstOwnerAction(form(fields))).toMatchObject({ ok: false, status: 404 });
  });
});
