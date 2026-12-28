import 'server-only';
import { and, eq, exists, gt, isNull, lte, ne } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { type DbOrTx, getDb } from '@/server/db/client';
import { sessions, users } from '@/server/db/schema';
import { randomToken, sha256Hex } from '@/server/lib/crypto';
import { getEnv } from '@/server/lib/env';
import {
  FOCUS_AFTER_LOGIN_COOKIE,
  FOCUS_AFTER_LOGIN_MAX_AGE_SECONDS,
} from '@/shared/focus-after-login';
import { type AuthUser, authUserColumns } from './auth-user';

/**
 * Sessão de login própria (docs/ARQUITETURA.md, seção 4).
 *
 * - Token aleatório de 32 bytes (base64url) no cookie `rj_session`
 *   (`__Host-rj_session` em produção; httpOnly, `secure` em produção,
 *   sameSite=lax). No banco fica só o
 *   SHA-256 (`sessions.token_hash`): quem lê o banco não consegue entrar.
 * - Expira após 30 dias **sem uso**: cada uso renova `expires_at` (no máximo
 *   uma escrita a cada 15 minutos por sessão), **sempre junto com o cookie**:
 *   o banco nunca passa a valer por mais tempo que o cookie do navegador
 *   (senão o navegador já deslogado continuaria recebendo os avisos presos à
 *   sessão, seção 23). Renova o `src/proxy.ts` (GET/HEAD, `renewSessionForProxy`)
 *   e, onde o cookie pode ser gravado (Server Action, Route Handler), o
 *   `getSessionState`; num Server Component fora do proxy (prefetch), não.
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
  | {
      status: 'active';
      session: SessionRow;
      user: AuthUser;
      renewed: boolean;
      /** Passou do intervalo de renovação e `touch: false` deixou a renovação para quem chamou. */
      renewalDue: boolean;
    };

/** Validade de uma sessão usada (ou renovada) em `now`. */
export function sessionExpiryFrom(now: Date): Date {
  return expiryFrom(now);
}

/**
 * Valida o token do cookie. Sessão vencida, de usuário excluído ou de conta
 * desativada é apagada na hora. Sessão válida é renovada (30 dias a partir
 * de agora) quando o último uso registrado passou de 15 minutos — ou, com
 * `touch: false`, devolvida com `renewalDue` para quem chamou renovar o
 * cookie antes do banco (`getSessionState`).
 */
export async function validateSessionToken(
  token: string | null | undefined,
  options: Options & { touch?: boolean } = {},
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
    return { status: 'active', session, user: authUser, renewed: false, renewalDue: false };
  }
  if (options.touch === false) {
    return { status: 'active', session, user: authUser, renewed: false, renewalDue: true };
  }
  const renewed = await touchSession(session.id, now, { db: database });
  return {
    status: 'active',
    session: renewed ?? session,
    user: authUser,
    renewed: true,
    renewalDue: false,
  };
}

/** Renova a sessão no banco (uso em `now`: mais 30 dias). Devolve a linha nova. */
export async function touchSession(
  sessionId: number,
  now: Date,
  options: Pick<Options, 'db'> = {},
): Promise<SessionRow | null> {
  const [renewed] = await (options.db ?? getDb())
    .update(sessions)
    .set({ lastSeenAt: now, expiresAt: expiryFrom(now) })
    .where(eq(sessions.id, sessionId))
    .returning();
  return renewed ?? null;
}

/**
 * Renovação feita pelo `src/proxy.ts` (que pode gravar cookie na resposta de
 * qualquer requisição, inclusive a de uma página): numa instrução só, renova
 * a sessão do token **se** ela vale, é de usuário ativo e não excluído, e o
 * último uso passou de 15 minutos; devolve a validade nova para o cookie
 * (o mesmo valor que ficou no banco), ou `null` sem mudar nada. Nunca apaga:
 * sessão vencida ou de conta desativada fica para a validação da página,
 * que manda ao login com o aviso certo (AUTH-012). Duas requisições
 * simultâneas renovam uma vez só (a segunda não passa no corte de 15 min).
 */
export async function renewSessionForProxy(
  token: string | null | undefined,
  options: Options = {},
): Promise<Date | null> {
  if (!token || token.length > MAX_TOKEN_LENGTH) {
    return null;
  }
  const now = options.now ?? new Date();
  const [renewed] = await (options.db ?? getDb())
    .update(sessions)
    .set({ lastSeenAt: now, expiresAt: expiryFrom(now) })
    .where(
      and(
        eq(sessions.tokenHash, hashSessionToken(token)),
        gt(sessions.expiresAt, now),
        lte(sessions.lastSeenAt, new Date(now.getTime() - SESSION_TOUCH_INTERVAL_MS)),
        exists(
          (options.db ?? getDb())
            .select({ id: users.id })
            .from(users)
            .where(
              and(eq(users.id, sessions.userId), eq(users.isActive, true), isNull(users.deletedAt)),
            ),
        ),
      ),
    )
    .returning({ expiresAt: sessions.expiresAt });
  return renewed?.expiresAt ?? null;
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

// A limpeza das vencidas mora em `session-cleanup.ts` (o worker a agenda e não pode
// carregar este módulo, que importa `next/headers`).
export { purgeExpiredSessions } from './session-cleanup';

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
 * cookie: com `throwIfReadOnly: false` a chamada devolve `false` em vez de
 * lançar (quem renova a sessão então não renova o banco, `getSessionState`);
 * o padrão lança, para quem precisa garantir a gravação (login).
 */
export async function setSessionCookie(
  token: string,
  expiresAt: Date,
  { throwIfReadOnly = true }: { throwIfReadOnly?: boolean } = {},
): Promise<boolean> {
  const store = await cookies();
  try {
    store.set({ name: sessionCookieName(), value: token, ...sessionCookieOptions(expiresAt) });
    return true;
  } catch (error) {
    if (throwIfReadOnly) {
      throw error;
    }
    return false;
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

/**
 * Depois de entrar (login, aceite de convite, primeiro acesso), a tela de destino leva o foco ao
 * título da página: o botão que enviou some com a navegação e o foco caía no `<body>` (ARQUITETURA
 * §15). O cookie curto guarda só o caminho de destino (sem segredo; o `FocusAfterLogin` do layout
 * raiz o lê e apaga). Só a tela com esse caminho move o foco: outra página aberta antes de a do
 * destino chegar apenas descarta o cookie.
 */
export async function markFocusAfterLogin(destination: string): Promise<void> {
  (await cookies()).set({
    name: FOCUS_AFTER_LOGIN_COOKIE,
    // O caminho cru: o Next codifica o valor (encodeURIComponent) ao montar o Set-Cookie, e o
    // `FocusAfterLogin` decodifica uma vez. Codificar aqui também dava `%252F` no cabeçalho, e o
    // destino lido (`%2Fpainel`) nunca batia com o endereço.
    value: destination,
    httpOnly: false,
    secure: getEnv().NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: FOCUS_AFTER_LOGIN_MAX_AGE_SECONDS,
  });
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
