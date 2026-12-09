import 'server-only';
import { and, eq, lte, ne } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { type DbOrTx, getDb } from '@/server/db/client';
import { sessions, users } from '@/server/db/schema';
import { randomToken, sha256Hex } from '@/server/lib/crypto';
import { getEnv } from '@/server/lib/env';
import { type AuthUser, authUserColumns } from './auth-user';

/**
 * Sessão de login própria (docs/ARQUITETURA.md, seção 4).
 *
 * - Token aleatório de 32 bytes (base64url) no cookie `rj_session`
 *   (`__Host-rj_session` em produção; httpOnly, `secure` em produção,
 *   sameSite=lax). No banco fica só o
 *   SHA-256 (`sessions.token_hash`): quem lê o banco não consegue entrar.
 * - Expira após 30 dias **sem uso**: cada uso renova `expires_at` (no máximo
 *   uma escrita a cada 15 minutos por sessão).
 * - Sair apaga a linha. Conta desativada ou excluída derruba a sessão na
 *   validação seguinte (EnsureUserIsActive do Laravel, AUTH-012).
 */

/** Nome do cookie fora de produção (http em desenvolvimento e nos testes). */
export const SESSION_COOKIE = 'rj_session';
/**
 * Nome em produção: o prefixo `__Host-` obriga Secure, Path=/ e nenhum
 * Domain, então um subdomínio irmão (ex.: o site institucional em
 * www.suaagencia.com.br) não consegue gravar por cima um cookie de sessão do
 * atacante (login CSRF / troca de sessão).
 */
export const SECURE_SESSION_COOKIE = '__Host-rj_session';

/** Nome do cookie de sessão no ambiente atual. */
export function sessionCookieName(): string {
  return getEnv().NODE_ENV === 'production' ? SECURE_SESSION_COOKIE : SESSION_COOKIE;
}
export const SESSION_IDLE_TIMEOUT_MS = 30 * 24 * 60 * 60 * 1000;
/** Intervalo mínimo entre duas renovações da mesma sessão no banco. */
export const SESSION_TOUCH_INTERVAL_MS = 15 * 60 * 1000;
const TOKEN_BYTES = 32;
/** Cookie com tamanho absurdo nem chega a ser consultado. */
const MAX_TOKEN_LENGTH = 128;

export type SessionRow = typeof sessions.$inferSelect;

export interface SessionMeta {
  ip?: string | null;
  userAgent?: string | null;
}

interface Options {
  db?: DbOrTx;
  now?: Date;
}

export function hashSessionToken(token: string): string {
  return sha256Hex(token);
}

function expiryFrom(now: Date): Date {
  return new Date(now.getTime() + SESSION_IDLE_TIMEOUT_MS);
}

function truncate(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return value.length > max ? value.slice(0, max) : value;
}

/** Cria a sessão e devolve o token em claro (só para o cookie). */
export async function createSession(
  userId: number,
  meta: SessionMeta = {},
  options: Options = {},
): Promise<{ token: string; session: SessionRow }> {
  const now = options.now ?? new Date();
  const token = randomToken(TOKEN_BYTES);
  const [session] = await (options.db ?? getDb())
    .insert(sessions)
    .values({
      tokenHash: hashSessionToken(token),
      userId,
      ip: truncate(meta.ip, 64),
      userAgent: truncate(meta.userAgent, 500),
      lastSeenAt: now,
      expiresAt: expiryFrom(now),
    })
    .returning();
  if (session === undefined) {
    throw new Error('Não foi possível gravar a sessão.');
  }
  return { token, session };
}

export type SessionValidation =
  | { status: 'none' }
  /** A conta foi desativada: a sessão foi apagada e o login mostra o aviso. */
  | { status: 'deactivated' }
  | { status: 'active'; session: SessionRow; user: AuthUser; renewed: boolean };

/**
 * Valida o token do cookie. Sessão vencida, de usuário excluído ou de conta
 * desativada é apagada na hora. Sessão válida é renovada (30 dias a partir
 * de agora) quando o último uso registrado passou de 15 minutos.
 */
export async function validateSessionToken(
  token: string | null | undefined,
  options: Options = {},
): Promise<SessionValidation> {
  if (!token || token.length > MAX_TOKEN_LENGTH) {
    return { status: 'none' };
  }
  const database = options.db ?? getDb();
  const now = options.now ?? new Date();
  const [row] = await database
    .select({
      session: sessions,
      user: { ...authUserColumns, deletedAt: users.deletedAt },
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenHash, hashSessionToken(token)))
    .limit(1);
  if (row === undefined) {
    return { status: 'none' };
  }
  const { session, user } = row;
  if (session.expiresAt.getTime() <= now.getTime() || user.deletedAt !== null) {
    await deleteSession(session.id, { db: database });
    return { status: 'none' };
  }
  if (!user.isActive) {
    await deleteSession(session.id, { db: database });
    return { status: 'deactivated' };
  }
  const { deletedAt: _deletedAt, ...authUser } = user;
  if (now.getTime() - session.lastSeenAt.getTime() < SESSION_TOUCH_INTERVAL_MS) {
    return { status: 'active', session, user: authUser, renewed: false };
  }
  const [renewed] = await database
    .update(sessions)
    .set({ lastSeenAt: now, expiresAt: expiryFrom(now) })
    .where(eq(sessions.id, session.id))
    .returning();
  return { status: 'active', session: renewed ?? session, user: authUser, renewed: true };
}

export async function deleteSession(sessionId: number, options: Options = {}): Promise<void> {
  await (options.db ?? getDb()).delete(sessions).where(eq(sessions.id, sessionId));
}

/**
 * Apaga a sessão do token (sair); devolve o usuário dela (ou `null` se não
 * havia). Token desconhecido não é erro. As inscrições de avisos presas à
 * sessão saem junto (cascade).
 */
export async function deleteSessionByToken(
  token: string,
  options: Options = {},
): Promise<number | null> {
  if (!token || token.length > MAX_TOKEN_LENGTH) {
    return null;
  }
  const [removed] = await (options.db ?? getDb())
    .delete(sessions)
    .where(eq(sessions.tokenHash, hashSessionToken(token)))
    .returning({ userId: sessions.userId });
  return removed?.userId ?? null;
}

/** Apaga todas as sessões do usuário (redefinição de senha), menos `exceptSessionId`. */
export async function deleteUserSessions(
  userId: number,
  options: Options & { exceptSessionId?: number } = {},
): Promise<number> {
  const condition =
    options.exceptSessionId === undefined
      ? eq(sessions.userId, userId)
      : and(eq(sessions.userId, userId), ne(sessions.id, options.exceptSessionId));
  const deleted = await (options.db ?? getDb())
    .delete(sessions)
    .where(condition)
    .returning({ id: sessions.id });
  return deleted.length;
}

/** Remove sessões vencidas (para uma rotina de limpeza). Devolve quantas apagou. */
export async function purgeExpiredSessions(options: Options = {}): Promise<number> {
  const now = options.now ?? new Date();
  const deleted = await (options.db ?? getDb())
    .delete(sessions)
    .where(lte(sessions.expiresAt, now))
    .returning({ id: sessions.id });
  return deleted.length;
}

// ---------------------------------------------------------------------------
// Cookie (Server Actions e Route Handlers podem gravar; Server Components só leem)

export interface SessionCookieOptions {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  path: '/';
  expires: Date;
}

export function sessionCookieOptions(expiresAt: Date): SessionCookieOptions {
  return {
    httpOnly: true,
    secure: getEnv().NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  };
}

export async function readSessionToken(): Promise<string | null> {
  const store = await cookies();
  return store.get(sessionCookieName())?.value ?? null;
}

/**
 * Grava o cookie da sessão. Em Server Component o Next não permite gravar
 * cookie: lá a chamada é ignorada (o cookie é renovado na próxima Server
 * Action ou rota que o grave), por isso `throwIfReadOnly` existe só para
 * quem precisa garantir a gravação (login).
 */
export async function setSessionCookie(
  token: string,
  expiresAt: Date,
  { throwIfReadOnly = true }: { throwIfReadOnly?: boolean } = {},
): Promise<void> {
  const store = await cookies();
  try {
    store.set({ name: sessionCookieName(), value: token, ...sessionCookieOptions(expiresAt) });
  } catch (error) {
    if (throwIfReadOnly) {
      throw error;
    }
  }
}

/**
 * Entrar (login, aceite de convite, primeiro acesso): grava o cookie da
 * sessão nova e encerra a sessão que o cookie deste navegador ainda tinha —
 * de outra pessoa que não saiu, ou da mesma por uma aba antiga do login. O
 * cookie antigo deixa de existir neste navegador e ninguém mais usaria a
 * sessão; com ela saem as inscrições de avisos presas a ela (seção 23: o
 * aparelho não continua recebendo os avisos de quem estava antes).
 */
export async function replaceSessionCookie(token: string, expiresAt: Date): Promise<void> {
  const previous = await readSessionToken();
  await setSessionCookie(token, expiresAt);
  if (previous !== null && previous !== token) {
    await deleteSessionByToken(previous);
  }
}

export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  try {
    // Com os mesmos atributos: o navegador ignora a remoção de um cookie
    // `__Host-` que venha sem Secure.
    const { expires: _expires, ...attributes } = sessionCookieOptions(new Date(0));
    store.delete({ name: sessionCookieName(), ...attributes });
  } catch {
    // Server Component: cookie somente leitura; a sessão já foi apagada no banco.
  }
}
