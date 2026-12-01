import 'server-only';
import { and, isNull, sql } from 'drizzle-orm';
import { issuePasswordResetToken, PASSWORD_RESET_TTL_MS } from '@/server/auth/tokens';
import { getDb } from '@/server/db/client';
import { users } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { sendMail } from '@/server/mail/send';
import { ROUTES } from '@/shared/routes';
import { forgotPasswordSchema, normalizeEmail } from '@/shared/schemas/auth';
import { MESSAGES } from '../rules';

/**
 * "Esqueci a senha" (AUTH-013, AUTH-014, AUTH-310): a resposta é **sempre**
 * a mesma, exista ou não o e-mail. Usuário excluído ou inexistente não
 * recebe nada; usuário desativado recebe (a redefinição não olha
 * `is_active`, AUTH-206); pedido repetido em menos de 60 s não gera e-mail.
 */
export async function requestPasswordReset(input: unknown): Promise<{ message: string }> {
  const data = parseInput(forgotPasswordSchema, input);
  const email = normalizeEmail(data.email);

  const [user] = await getDb()
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email}`, isNull(users.deletedAt)))
    .limit(1);

  if (user !== undefined) {
    const issued = await issuePasswordResetToken(email);
    if (issued.status === 'created') {
      try {
        await sendMail('password-reset', user.email, {
          name: user.name,
          resetUrl: `${getEnv().APP_URL}${ROUTES.resetPassword(issued.token, user.email)}`,
          expiresInMinutes: PASSWORD_RESET_TTL_MS / 60_000,
        });
      } catch (error) {
        // A resposta não pode mudar (revelaria que o e-mail existe).
        logger.error({ err: error }, 'Falha ao enfileirar o e-mail de redefinição de senha');
      }
    }
  }

  return { message: MESSAGES.passwordResetRequested };
}
