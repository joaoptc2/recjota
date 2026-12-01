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
  hitRateLimit,
  inspectRateLimit,
  loginThrottleKey,
  RATE_LIMITS,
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
 * 2. bloqueio: com 5 falhas no último minuto para este e-mail+IP, recusa
 *    (mesmo com a senha certa) dizendo quantos segundos faltam;
 * 3. credencial errada (ou usuário inexistente/excluído) conta uma falha e
 *    responde sempre "E-mail ou senha incorretos.";
 * 4. conta desativada é recusada sem contar nem zerar falhas;
 * 5. sucesso zera as falhas, grava `last_login_at` e abre a sessão.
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

  const limit = await inspectRateLimit(RATE_LIMITS.loginFailures, throttleKey);
  if (limit.limited) {
    throw ValidationError.field('email', MESSAGES.tooManyLoginAttempts(limit.retryAfterSeconds));
  }

  const db = getDb();
  const [row] = await db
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
    await hitRateLimit(RATE_LIMITS.loginFailures, throttleKey);
    throw ValidationError.field('email', MESSAGES.invalidCredentials);
  }

  if (!row.isActive) {
    throw ValidationError.field('email', MESSAGES.inactiveAccount);
  }

  await clearRateLimit(RATE_LIMITS.loginFailures, throttleKey);

  const now = new Date();
  const changes: Partial<typeof users.$inferInsert> = { lastLoginAt: now };
  if (needsRehash(row.password)) {
    // Parâmetros do hash mudaram: regrava no login (rehash_on_login, AUTH-305).
    changes.password = await hashPassword(data.password);
  }
  const [updated] = await db.update(users).set(changes).where(eq(users.id, row.id)).returning();
  const user = toAuthUser(updated ?? { ...row, lastLoginAt: now });
  const { token, session } = await createSession(user.id, meta, { now });

  return {
    user,
    token,
    session,
    redirectTo: safeRedirectPath(data.returnTo) ?? homeFor(user.type),
  };
}
