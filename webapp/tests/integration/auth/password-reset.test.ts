import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { verifyPassword } from '@/server/auth/password';
import { createSession, validateSessionToken } from '@/server/auth/session';
import { hashToken, issuePasswordResetToken } from '@/server/auth/tokens';
import { getDb } from '@/server/db/client';
import { passwordResetTokens, users } from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { login } from '@/server/modules/users/actions/login';
import { requestPasswordReset } from '@/server/modules/users/actions/request-password-reset';
import { resetPassword } from '@/server/modules/users/actions/reset-password';
import { RoleName } from '@/shared/enums';
import { TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser, FACTORY_PASSWORD } from '../../helpers/factories';
import { linkIn, mailsTo, useInlineMail } from '../../helpers/mail';

const SAME_MESSAGE = 'Se este e-mail estiver cadastrado, enviamos um link para redefinir a senha.';
const FAILED = 'Não foi possível redefinir a senha. O link pode ter expirado — peça um novo.';
const NEW_PASSWORD = 'nova-senha-123';

function tokenFrom(email: string): string {
  const [mail] = mailsTo(email);
  if (!mail) throw new Error(`Nenhum e-mail para ${email}`);
  const url = linkIn(mail, '/redefinir-senha/');
  expect(url.searchParams.get('email')).toBe(email);
  return decodeURIComponent(url.pathname.replace('/redefinir-senha/', ''));
}

async function resetError(input: Record<string, unknown>) {
  try {
    await resetPassword(input);
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return (error as ValidationError).fieldErrors;
  }
  throw new Error('A redefinição deveria ter falhado.');
}

describe('redefinição de senha', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('fluxo completo: pede, recebe o link, redefine, o token não vale de novo e entra com a nova senha', async () => {
    const user = await createUser({
      role: RoleName.Gestor,
      email: 'ana@agencia.test',
      name: 'Ana',
    });
    const oldSession = await createSession(user.id);

    expect(await requestPasswordReset({ email: ' ANA@agencia.test ' })).toEqual({
      message: SAME_MESSAGE,
    });
    const mails = mailsTo('ana@agencia.test');
    expect(mails).toHaveLength(1);
    expect(mails[0]?.template).toBe('password-reset');
    expect(mails[0]?.subject).toBe('Redefinição de senha — Recjota');
    expect(mails[0]?.html).toContain('Redefinir senha');
    expect(mails[0]?.text).toContain('60 minutos');
    const token = tokenFrom('ana@agencia.test');
    expect(token).toMatch(/^[A-Za-z0-9]{64}$/);

    // No banco só o SHA-256.
    const [row] = await getDb().select().from(passwordResetTokens);
    expect(row?.email).toBe('ana@agencia.test');
    expect(row?.token).toBe(hashToken(token));

    const result = await resetPassword({
      token,
      email: 'ana@agencia.test',
      password: NEW_PASSWORD,
      passwordConfirmation: NEW_PASSWORD,
    });
    expect(result).toEqual({
      message: 'Senha redefinida. Faça login com a nova senha.',
      redirectTo: '/entrar',
    });

    const [updated] = await getDb().select().from(users).where(eq(users.id, user.id));
    expect(await verifyPassword(updated?.password ?? '', NEW_PASSWORD)).toBe(true);
    expect(updated?.rememberToken).toHaveLength(60);
    expect(updated?.rememberToken).not.toBe(user.rememberToken);
    // Sessões abertas caem (decisão do webapp).
    expect((await validateSessionToken(oldSession.token)).status).toBe('none');
    expect(await getDb().select().from(passwordResetTokens)).toHaveLength(0);

    // Uso único.
    expect(
      await resetError({
        token,
        email: 'ana@agencia.test',
        password: 'outra-senha-1',
        passwordConfirmation: 'outra-senha-1',
      }),
    ).toEqual({ email: [FAILED] });

    await expect(
      login({ email: 'ana@agencia.test', password: FACTORY_PASSWORD }, TEST_META),
    ).rejects.toBeInstanceOf(ValidationError);
    const ok = await login({ email: 'ana@agencia.test', password: NEW_PASSWORD }, TEST_META);
    expect(ok.redirectTo).toBe('/painel');
  });

  it('a resposta é igual para e-mail inexistente e excluído, e nada é enviado', async () => {
    await createUser({
      role: RoleName.Gestor,
      email: 'excluido@agencia.test',
      deletedAt: new Date(),
    });
    expect(await requestPasswordReset({ email: 'ninguem@agencia.test' })).toEqual({
      message: SAME_MESSAGE,
    });
    expect(await requestPasswordReset({ email: 'excluido@agencia.test' })).toEqual({
      message: SAME_MESSAGE,
    });
    expect(mailsTo('ninguem@agencia.test')).toHaveLength(0);
    expect(mailsTo('excluido@agencia.test')).toHaveLength(0);
    expect(await getDb().select().from(passwordResetTokens)).toHaveLength(0);
  });

  it('pedido repetido em menos de 60 s não gera outro token nem outro e-mail', async () => {
    await createUser({ role: RoleName.Gestor, email: 'b@agencia.test' });
    await requestPasswordReset({ email: 'b@agencia.test' });
    expect(await requestPasswordReset({ email: 'b@agencia.test' })).toEqual({
      message: SAME_MESSAGE,
    });
    expect(mailsTo('b@agencia.test')).toHaveLength(1);

    // Passado o intervalo, um novo pedido substitui o token anterior.
    const first = tokenFrom('b@agencia.test');
    await getDb()
      .update(passwordResetTokens)
      .set({ createdAt: new Date(Date.now() - 61_000) })
      .where(eq(passwordResetTokens.email, 'b@agencia.test'));
    const reissued = await issuePasswordResetToken('b@agencia.test');
    expect(reissued.status).toBe('created');
    expect(
      await resetError({
        token: first,
        email: 'b@agencia.test',
        password: NEW_PASSWORD,
        passwordConfirmation: NEW_PASSWORD,
      }),
    ).toEqual({ email: [FAILED] });
  });

  it('token vencido (mais de 60 minutos) e token de outro e-mail são recusados', async () => {
    await createUser({ role: RoleName.Gestor, email: 'c@agencia.test' });
    await createUser({ role: RoleName.Gestor, email: 'd@agencia.test' });
    await requestPasswordReset({ email: 'c@agencia.test' });
    const token = tokenFrom('c@agencia.test');

    expect(
      await resetError({
        token,
        email: 'd@agencia.test',
        password: NEW_PASSWORD,
        passwordConfirmation: NEW_PASSWORD,
      }),
    ).toEqual({ email: [FAILED] });

    await getDb()
      .update(passwordResetTokens)
      .set({ createdAt: new Date(Date.now() - 61 * 60_000) })
      .where(eq(passwordResetTokens.email, 'c@agencia.test'));
    expect(
      await resetError({
        token,
        email: 'c@agencia.test',
        password: NEW_PASSWORD,
        passwordConfirmation: NEW_PASSWORD,
      }),
    ).toEqual({ email: [FAILED] });

    // E-mail sem conta: o mesmo erro único no campo do e-mail (AUTH-017).
    expect(
      await resetError({
        token,
        email: 'ninguem@agencia.test',
        password: NEW_PASSWORD,
        passwordConfirmation: NEW_PASSWORD,
      }),
    ).toEqual({ email: [FAILED] });
  });

  it('valida senha e confirmação antes de tocar no token', async () => {
    await createUser({ role: RoleName.Gestor, email: 'e@agencia.test' });
    await requestPasswordReset({ email: 'e@agencia.test' });
    const token = tokenFrom('e@agencia.test');
    expect(
      await resetError({
        token,
        email: 'e@agencia.test',
        password: 'curta',
        passwordConfirmation: 'curta',
      }),
    ).toEqual({
      password: ['A senha precisa de pelo menos 8 caracteres. Escolha uma senha mais longa.'],
    });
    expect(
      await resetError({
        token,
        email: 'e@agencia.test',
        password: NEW_PASSWORD,
        passwordConfirmation: 'diferente-123',
      }),
    ).toEqual({ password: ['A confirmação da senha não confere.'] });
    expect(await getDb().select().from(passwordResetTokens)).toHaveLength(1);
  });

  it('conta desativada consegue redefinir, mas o login continua recusado', async () => {
    await createUser({ role: RoleName.Gestor, email: 'f@agencia.test', isActive: false });
    await requestPasswordReset({ email: 'f@agencia.test' });
    const token = tokenFrom('f@agencia.test');
    await resetPassword({
      token,
      email: 'f@agencia.test',
      password: NEW_PASSWORD,
      passwordConfirmation: NEW_PASSWORD,
    });
    await expect(
      login({ email: 'f@agencia.test', password: NEW_PASSWORD }, TEST_META),
    ).rejects.toMatchObject({
      fieldErrors: { email: ['Sua conta está desativada. Fale com a agência para reativá-la.'] },
    });
  });
});
