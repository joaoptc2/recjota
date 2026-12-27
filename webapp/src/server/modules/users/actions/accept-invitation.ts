import 'server-only';
import { eq, sql } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import { type AuthUser, toAuthUser } from '@/server/auth/auth-user';
import { hashPassword } from '@/server/auth/password';
import { assertPasswordNotCompromised } from '@/server/auth/pwned-passwords';
import { createSession, type SessionMeta, type SessionRow } from '@/server/auth/session';
import { findUsableInvitation } from '@/server/auth/tokens';
import { RoleName } from '@/server/authz/roles';
import { withTransaction } from '@/server/db/client';
import { clients, clientUser, invitations, users } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { FORM_ERROR_KEY, NotFoundError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { homeFor } from '@/shared/routes';
import { acceptInvitationSchema } from '@/shared/schemas/auth';
import { currentPasswordPolicy, MESSAGES } from '../rules';

/**
 * Aceite de convite (InvitationController do Laravel, AUTH-030 a AUTH-036).
 * Numa transação: cria o usuário (nome digitado, **e-mail do convite**, tipo
 * coerente com o papel, fuso do cliente ou da agência, ativo, com os módulos
 * do convite — ESPEC-FASE-5, P-D10), dá o papel,
 * vincula ao cliente do convite (papel do convite, sem contato principal) e
 * marca o convite como aceito. Depois abre a sessão — a pessoa já entra.
 *
 * Convite inexistente, aceito, revogado ou vencido → `NotFoundError` (404).
 * E-mail que ganhou conta depois do convite → erro acionável no formulário
 * (no Laravel virava página de erro de banco, AUTH-210).
 */

export interface AcceptInvitationResult {
  user: AuthUser;
  token: string;
  session: SessionRow;
  redirectTo: string;
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if ((current as { code?: unknown }).code === '23505') {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export async function acceptInvitation(
  plainToken: string,
  input: unknown,
  meta: SessionMeta = {},
): Promise<AcceptInvitationResult> {
  if ((await findUsableInvitation(plainToken)) === null) {
    throw new NotFoundError(MESSAGES.invitationNotFound);
  }
  const data = parseInput(acceptInvitationSchema(currentPasswordPolicy()), input);
  await assertPasswordNotCompromised(data.password);
  const passwordHash = await hashPassword(data.password);

  try {
    return await withTransaction(async (tx) => {
      const invitation = await findUsableInvitation(plainToken, { db: tx, forUpdate: true });
      if (invitation === null) {
        throw new NotFoundError(MESSAGES.invitationNotFound);
      }

      const [taken] = await tx
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = lower(${invitation.email})`)
        .limit(1);
      if (taken !== undefined) {
        throw ValidationError.field(FORM_ERROR_KEY, MESSAGES.invitationEmailTaken);
      }

      let timezone = getEnv().AGENCY_DEFAULT_TIMEZONE;
      if (invitation.clientId !== null) {
        const [client] = await tx
          .select({ timezone: clients.timezone, deletedAt: clients.deletedAt })
          .from(clients)
          .where(eq(clients.id, invitation.clientId))
          .limit(1);
        // Cliente arquivado: o fuso cai no padrão da agência (AUTH-211).
        if (client && client.deletedAt === null && client.timezone) {
          timezone = client.timezone;
        }
      }

      const [created] = await tx
        .insert(users)
        .values({
          name: data.name,
          email: invitation.email,
          password: passwordHash,
          type: RoleName.userType(invitation.role),
          role: invitation.role,
          // Os módulos escolhidos no convite (ESPEC-FASE-5, P-D10): nulo = o padrão do papel.
          modules: invitation.modules ?? null,
          timezone,
          isActive: true,
        })
        .returning();
      if (created === undefined) {
        throw new Error('Não foi possível gravar o usuário.');
      }

      if (invitation.clientId !== null) {
        await tx.insert(clientUser).values({
          clientId: invitation.clientId,
          userId: created.id,
          role: invitation.role,
          isPrimaryContact: false,
        });
      }

      const now = new Date();
      await tx
        .update(invitations)
        .set({ acceptedAt: now, acceptedUserId: created.id })
        .where(eq(invitations.id, invitation.id));

      // "created" sem causador: o usuário nasce antes de entrar (AUTH-313).
      await auditModelChange(
        { model: 'User', event: 'created', subjectId: created.id, after: created },
        tx,
      );

      const user = toAuthUser(created);
      const { token, session } = await createSession(user.id, meta, { db: tx, now });
      return { user, token, session, redirectTo: homeFor(user.type) };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw ValidationError.field(FORM_ERROR_KEY, MESSAGES.invitationEmailTaken);
    }
    throw error;
  }
}
