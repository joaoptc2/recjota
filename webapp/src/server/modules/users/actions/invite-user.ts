import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  generateToken,
  hashToken,
  invitationExpiry,
  revokePendingInvitations,
} from '@/server/auth/tokens';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { invitationPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { invitableRoles, RoleName } from '@/server/authz/roles';
import { getDb, withTransaction } from '@/server/db/client';
import { clients, invitations, users } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { DomainError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { sendMail } from '@/server/mail/send';
import { ROUTES } from '@/shared/routes';
import { inviteUserSchema } from '@/shared/schemas/auth';
import { MESSAGES } from '../rules';

/**
 * Convida alguém por e-mail (InviteUser do Laravel, AUTH-020 a AUTH-028):
 * - e-mail normalizado (trim + minúsculas);
 * - recusa se já existe usuário com o e-mail, inclusive excluído;
 * - papel de cliente exige cliente; o tipo segue o papel;
 * - só owner convida owner; usuário do cliente só convida papéis de cliente;
 * - convite da agência (sem cliente) só por owner/admin, convite de cliente
 *   só por quem alcança o cliente (InvitationPolicy);
 * - revoga os convites pendentes do mesmo e-mail e cria o novo (7 dias),
 *   numa transação; o token em claro só vai no e-mail (fila `mail`).
 */

export type InvitationSummary = Omit<typeof invitations.$inferSelect, 'token'>;

export async function inviteUser(
  ctx: RequestContext,
  input: unknown,
): Promise<{ invitation: InvitationSummary; message: string }> {
  assertCan(ctx, invitationPolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(inviteUserSchema, input);

  if (!invitableRoles(actor).includes(data.role)) {
    throw ValidationError.field('role', MESSAGES.invalidRole);
  }

  const db = getDb();
  let client: { id: number; name: string; timezone: string } | null = null;
  if (data.clientUlid !== null) {
    const [found] = await db
      .select({ id: clients.id, name: clients.name, timezone: clients.timezone })
      .from(clients)
      .where(and(eq(clients.ulid, data.clientUlid), isNull(clients.deletedAt)))
      .limit(1);
    if (found === undefined) {
      throw ValidationError.field('clientUlid', MESSAGES.inviteClientNotFound);
    }
    client = found;
  }

  if (RoleName.userType(data.role) === 'client' && client === null) {
    throw ValidationError.field('email', MESSAGES.inviteClientRequired);
  }

  assertCan(ctx, invitationPolicy, 'view', { clientId: client?.id ?? null });

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${data.email}`)
    .limit(1);
  if (existing !== undefined) {
    throw ValidationError.field('email', MESSAGES.inviteUserExists);
  }

  const plainToken = generateToken();
  const invitation = await withTransaction(async (tx) => {
    await revokePendingInvitations(data.email, { db: tx });
    const [created] = await tx
      .insert(invitations)
      .values({
        token: hashToken(plainToken),
        email: data.email,
        name: data.name,
        type: RoleName.userType(data.role),
        role: data.role,
        clientId: client?.id ?? null,
        invitedBy: actor.id,
        expiresAt: invitationExpiry(),
      })
      .returning();
    if (created === undefined) {
      throw new Error('Não foi possível gravar o convite.');
    }
    return created;
  });

  try {
    const env = getEnv();
    await sendMail('user-invited', data.email, {
      acceptUrl: `${env.APP_URL}${ROUTES.invitation(plainToken)}`,
      inviterName: actor.name,
      roleLabel: RoleName.label(data.role),
      clientName: client?.name ?? null,
      expiresAt: invitation.expiresAt.toISOString(),
      // Vencimento no fuso do cliente do convite; sem cliente, no da agência (AUTH-198).
      timezone: client?.timezone || env.AGENCY_DEFAULT_TIMEZONE,
    });
  } catch (error) {
    logger.error(
      { err: error, invitation: invitation.ulid },
      'Falha ao enfileirar o e-mail do convite',
    );
    throw new DomainError(MESSAGES.inviteMailFailed, {
      code: 'invitation_mail_failed',
      status: 503,
      cause: error,
    });
  }

  const { token: _token, ...summary } = invitation;
  return { invitation: summary, message: MESSAGES.inviteSent(data.email) };
}
