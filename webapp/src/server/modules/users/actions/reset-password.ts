import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { hashPassword } from '@/server/auth/password';
import { assertPasswordNotCompromised } from '@/server/auth/pwned-passwords';
import { deleteUserSessions } from '@/server/auth/session';
import {
  checkPasswordResetToken,
  consumePasswordResetToken,
  generateToken,
} from '@/server/auth/tokens';
import { getDb, withTransaction } from '@/server/db/client';
import { users } from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { ROUTES } from '@/shared/routes';
import { normalizeEmail, resetPasswordSchema } from '@/shared/schemas/auth';
import { currentPasswordPolicy, MESSAGES } from '../rules';

/**
 * Redefinição de senha (AUTH-016, AUTH-017): token válido por 60 minutos e
 * de uso único. Grava a nova senha e um `remember_token` novo, consome o
 * token e **encerra todas as sessões abertas do usuário** (o Laravel não
 * fazia isso, AUTH-207; decisão em docs/ARQUITETURA.md, 4.1) — e com elas as
 * inscrições de avisos no aparelho, presas à sessão (cascade, PUSH-SESSAO): o
 * celular perdido deixa de mostrar avisos na tela de bloqueio. Não entra
 * automaticamente: a pessoa vai para o login.
 */
export async function resetPassword(
  input: unknown,
): Promise<{ message: string; redirectTo: string }> {
  const data = parseInput(resetPasswordSchema(currentPasswordPolicy()), input);
  await assertPasswordNotCompromised(data.password);
  const email = normalizeEmail(data.email);

  const [user] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email}`, isNull(users.deletedAt)))
    .limit(1);

  if (user === undefined || !(await checkPasswordResetToken(email, data.token))) {
    throw ValidationError.field('email', MESSAGES.passwordResetFailed);
  }

  const passwordHash = await hashPassword(data.password);
  await withTransaction(async (tx) => {
    // Consumo atômico: dois envios do mesmo link não redefinem duas vezes.
    if (!(await consumePasswordResetToken(email, data.token, { db: tx }))) {
      throw ValidationError.field('email', MESSAGES.passwordResetFailed);
    }
    await tx
      .update(users)
      .set({ password: passwordHash, rememberToken: generateToken(60) })
      .where(eq(users.id, user.id));
    // As inscrições de Web Push saem junto (push_subscriptions.session_id em cascade).
    await deleteUserSessions(user.id, { db: tx });
  });

  return { message: MESSAGES.passwordResetDone, redirectTo: ROUTES.login };
}
