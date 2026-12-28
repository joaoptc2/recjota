import 'server-only';
import { randomInt } from 'node:crypto';
import { and, eq, gt, inArray, isNull } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { invitations, passwordResetTokens } from '@/server/db/schema';
import { safeEqual, sha256Hex } from '@/server/lib/crypto';

/**
 * Tokens enviados por e-mail: redefinição de senha e convite.
 *
 * Mesmas regras do Laravel: token aleatório de 64 caracteres
 * (`Str::random(64)`), só o SHA-256 em hex no banco, expiração e uso único.
 * - Redefinição (AUTH-014): uma linha por e-mail em `password_reset_tokens`
 *   (pedido novo substitui o anterior), vale 60 minutos, novo token para o
 *   mesmo e-mail só 60 s depois do anterior; usar apaga a linha.
 * - Convite (AUTH-024, AUTH-029): utilizável enquanto não aceito, não
 *   revogado e não vencido.
 */

export const TOKEN_LENGTH = 64;
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
export const PASSWORD_RESET_THROTTLE_MS = 60 * 1000;
export const INVITATION_VALID_DAYS = 7;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Token de 64 caracteres alfanuméricos (sorteio uniforme, crypto). */
export function generateToken(length: number = TOKEN_LENGTH): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ALPHABET[randomInt(ALPHABET.length)];
  }
  return out;
}

/** SHA-256 em hex: o que vai para o banco no lugar do token em claro. */
export function hashToken(plain: string): string {
  return sha256Hex(plain);
}

/** Token com cara de token (evita consulta para lixo na URL). */
export function isWellFormedToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9]{16,128}$/.test(value);
}

// ---------------------------------------------------------------------------
// Redefinição de senha

interface Options {
  db?: DbOrTx;
  now?: Date;
}

export type PasswordResetIssue =
  | { status: 'created'; token: string }
  /** Pedido repetido em menos de 60 s: nada é gerado (a tela mostra a mesma mensagem). */
  | { status: 'throttled' };

/**
 * Gera o token de redefinição para o e-mail (já normalizado em minúsculas),
 * substituindo o anterior.
 */
export async function issuePasswordResetToken(
  email: string,
  options: Options = {},
): Promise<PasswordResetIssue> {
  const database = options.db ?? getDb();
  const now = options.now ?? new Date();
  const [existing] = await database
    .select({ createdAt: passwordResetTokens.createdAt })
    .from(passwordResetTokens)
    .where(eq(passwordResetTokens.email, email))
    .limit(1);
  if (existing && now.getTime() - existing.createdAt.getTime() < PASSWORD_RESET_THROTTLE_MS) {
    return { status: 'throttled' };
  }
  const token = generateToken();
  await database
    .insert(passwordResetTokens)
    .values({ email, token: hashToken(token), createdAt: now })
    .onConflictDoUpdate({
      target: passwordResetTokens.email,
      set: { token: hashToken(token), createdAt: now },
    });
  return { token, status: 'created' };
}

/**
 * Confere o token de redefinição do e-mail: `true` só se o hash bate e o
 * pedido tem menos de 60 minutos. Não consome (ver `deletePasswordResetToken`).
 */
export async function checkPasswordResetToken(
  email: string,
  token: string,
  options: Options = {},
): Promise<boolean> {
  const database = options.db ?? getDb();
  const now = options.now ?? new Date();
  const [row] = await database
    .select()
    .from(passwordResetTokens)
    .where(eq(passwordResetTokens.email, email))
    .limit(1);
  if (row === undefined) {
    return false;
  }
  if (now.getTime() - row.createdAt.getTime() >= PASSWORD_RESET_TTL_MS) {
    return false;
  }
  return safeEqual(row.token, hashToken(token));
}

/**
 * Consome o token numa operação atômica (apaga a linha só se o hash bate e
 * o pedido tem menos de 60 minutos): dois envios do mesmo link não
 * redefinem duas vezes. `true` se consumiu.
 */
export async function consumePasswordResetToken(
  email: string,
  token: string,
  options: Options = {},
): Promise<boolean> {
  const now = options.now ?? new Date();
  const deleted = await (options.db ?? getDb())
    .delete(passwordResetTokens)
    .where(
      and(
        eq(passwordResetTokens.email, email),
        eq(passwordResetTokens.token, hashToken(token)),
        gt(passwordResetTokens.createdAt, new Date(now.getTime() - PASSWORD_RESET_TTL_MS)),
      ),
    )
    .returning({ email: passwordResetTokens.email });
  return deleted.length > 0;
}

export async function deletePasswordResetToken(email: string, options: Options = {}) {
  await (options.db ?? getDb())
    .delete(passwordResetTokens)
    .where(eq(passwordResetTokens.email, email));
}

// ---------------------------------------------------------------------------
// Convite

export type InvitationRow = typeof invitations.$inferSelect;

/** Convite utilizável = não aceito, não revogado e não vencido (AUTH-029). */
export function isInvitationUsable(
  invitation: Pick<InvitationRow, 'acceptedAt' | 'revokedAt' | 'expiresAt'>,
  now: Date = new Date(),
): boolean {
  return (
    invitation.acceptedAt === null &&
    invitation.revokedAt === null &&
    invitation.expiresAt.getTime() > now.getTime()
  );
}

/** Data de vencimento de um convite criado agora (7 dias, AUTH-026). */
export function invitationExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + INVITATION_VALID_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * Convite utilizável pelo token em claro da URL, ou `null` (a tela responde
 * 404: inexistente, aceito, revogado ou vencido — AUTH-030).
 * `forUpdate` trava a linha (aceite concorrente do mesmo convite).
 */
export async function findUsableInvitation(
  token: string,
  options: Options & { forUpdate?: boolean } = {},
): Promise<InvitationRow | null> {
  if (!isWellFormedToken(token)) {
    return null;
  }
  const database = options.db ?? getDb();
  const query = database
    .select()
    .from(invitations)
    .where(eq(invitations.token, hashToken(token)))
    .limit(1);
  const [row] = options.forUpdate ? await query.for('update') : await query;
  if (row === undefined || !isInvitationUsable(row, options.now)) {
    return null;
  }
  return row;
}

/**
 * Revoga os convites indicados que ainda estão pendentes (não aceitos, não
 * revogados). Quem chama escolhe os ids depois de conferir a policy de cada
 * um (`inviteUser`): não existe revogação "de todos do e-mail" sem
 * autorização (AUTH-025, divergência registrada em ARQUITETURA §5.1).
 */
export async function revokeInvitationsById(
  ids: readonly number[],
  options: Options = {},
): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  const now = options.now ?? new Date();
  await (options.db ?? getDb())
    .update(invitations)
    .set({ revokedAt: now })
    .where(
      and(
        inArray(invitations.id, [...ids]),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    );
}
