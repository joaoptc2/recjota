import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { type AuthUser, toAuthUser } from '@/server/auth/auth-user';
import {
  burnPasswordCheck,
  hashPassword,
  needsRehash,
  verifyPassword,
} from '@/server/auth/password';
import {
  clearRateLimit,
  loginThrottleKey,
  RATE_LIMITS,
  reserveRateLimit,
} from '@/server/auth/rate-limit';
import { createSession, type SessionMeta, type SessionRow } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { users } from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { homeFor, safeRedirectPath } from '@/shared/routes';
import { loginSchema, normalizeEmail } from '@/shared/schemas/auth';
import { MESSAGES } from '../rules';

/**
 * Login por e-mail e senha (LoginController + LoginRequest do Laravel,
 * AUTH-002 a AUTH-007). Ordem:
 * 1. valida a entrada — campo vazio ou e-mail inválido não conta tentativa;
 * 2. bloqueio: reserva atomicamente uma das 5 vagas do último minuto para
 *    este e-mail+IP (/64 no IPv6) antes de conferir a senha; sem vaga,
 *    recusa (mesmo com a senha certa) dizendo quantos segundos faltam.
 *    Tentativas simultâneas não passam todas antes de a falha ser registrada;
 * 3. credencial errada (ou usuário inexistente/excluído) mantém a vaga como
 *    falha e responde sempre "E-mail ou senha incorretos.";
 * 4. conta desativada é recusada devolvendo a vaga (não conta nem zera);
 * 5. sucesso zera as falhas, grava `last_login_at` e abre a sessão.
 *    Erro inesperado no meio devolve a vaga.
 *
 * Não grava o cookie: quem chama (`loginAction`) faz isso com o token.
 */

export interface LoginMeta extends SessionMeta {
  ip: string;
}

export interface LoginSuccess {
  user: AuthUser;
  /** Token em claro da sessão (só para o cookie). */
  token: string;
  session: SessionRow;
  /** URL pretendida (se segura) ou a área do usuário. */
  redirectTo: string;
}

export async function login(input: unknown, meta: LoginMeta): Promise<LoginSuccess> {
  const data = parseInput(loginSchema, input);
  const email = normalizeEmail(data.email);
  const throttleKey = loginThrottleKey(email, meta.ip);

  const reservation = await reserveRateLimit(RATE_LIMITS.loginFailures, throttleKey);
  if (reservation.limited) {
    throw ValidationError.field(
      'email',
      MESSAGES.tooManyLoginAttempts(reservation.retryAfterSeconds),
    );
  }

  const db = getDb();
  let row: typeof users.$inferSelect | undefined;
  let settled = false;
  try {
    [row] = await db
      .select()
      .from(users)
      .where(and(sql`lower(${users.email}) = ${email}`, isNull(users.deletedAt)))
      .limit(1);

    let valid = false;
    if (row === undefined) {
      // Mesmo tempo de resposta exista ou não o e-mail.
      await burnPasswordCheck(data.password);
    } else {
      valid = await verifyPassword(row.password, data.password);
    }
    if (row === undefined || !valid) {
      // A vaga reservada fica como a falha desta tentativa.
      settled = true;
      throw ValidationError.field('email', MESSAGES.invalidCredentials);
    }

    if (!row.isActive) {
      throw ValidationError.field('email', MESSAGES.inactiveAccount);
    }

    await clearRateLimit(RATE_LIMITS.loginFailures, throttleKey);
    settled = true;
  } catch (error) {
    if (!settled) {
      // Conta desativada ou erro inesperado: a tentativa não conta.
      await reservation.release().catch(() => undefined);
    }
    throw error;
  }

  const now = new Date();
  const changes: Partial<Record<keyof typeof users.$inferInsert, unknown>> = { lastLoginAt: now };
  if (needsRehash(row.password)) {
    // Parâmetros do hash mudaram, ou é o bcrypt importado do Laravel: regrava em argon2id no
    // login (rehash_on_login, AUTH-305; ARQUITETURA §4.1). **Só se o hash ainda for o que foi
    // conferido:** uma redefinição de senha (ou outro login que já regravou) entre a leitura e
    // esta gravação não é desfeita — sem a condição, a senha antiga voltaria a valer.
    const rehashed = await hashPassword(data.password);
    changes.password = sql`case when ${users.password} = ${row.password} then ${rehashed} else ${users.password} end`;
  }
  const [updated] = await db
    .update(users)
    .set(changes as Partial<typeof users.$inferInsert>)
    .where(eq(users.id, row.id))
    .returning();
  const user = toAuthUser(updated ?? { ...row, lastLoginAt: now });
  const { token, session } = await createSession(user.id, meta, { now });

  return {
    user,
    token,
    session,
    redirectTo: safeRedirectPath(data.returnTo) ?? homeFor(user.type),
  };
}
