import 'server-only';
import { eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { invitationPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { clients, invitations } from '@/server/db/schema';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { MESSAGES } from '../rules';
import { inviteUser } from './invite-user';

/**
 * Reenvia um convite (tela nova; no Laravel o caminho era convidar de novo o
 * mesmo e-mail, que revogava o anterior, AUTH-025). Exige poder cancelar o
 * convite (`revoke`, mesmo escopo) e que ele não tenha sido aceito nem
 * cancelado (vencido pode). Faz um convite novo com os mesmos dados pelo
 * `inviteUser`, que confere tudo de novo (usuário já existente, papel,
 * cliente, policy), revoga o antigo na mesma transação e manda o e-mail com
 * mais 7 dias. Os módulos do convite ficam os mesmos (ESPEC-FASE-5, P-D10).
 */
export async function resendInvitation(
  ctx: RequestContext,
  invitationUlid: string,
): Promise<{ message: string }> {
  if (!isUlid(invitationUlid)) {
    throw new NotFoundError();
  }
  const db = getDb();
  const [invitation] = await db
    .select({
      id: invitations.id,
      email: invitations.email,
      name: invitations.name,
      role: invitations.role,
      modules: invitations.modules,
      clientId: invitations.clientId,
      acceptedAt: invitations.acceptedAt,
      revokedAt: invitations.revokedAt,
    })
    .from(invitations)
    .where(eq(invitations.ulid, invitationUlid))
    .limit(1);
  if (invitation === undefined) {
    throw new NotFoundError();
  }
  assertCan(ctx, invitationPolicy, 'revoke', invitation);
  if (invitation.acceptedAt !== null || invitation.revokedAt !== null) {
    throw new DomainError(MESSAGES.invitationNotPending, {
      code: 'invitation_not_pending',
      status: 409,
    });
  }
  let clientUlid: string | null = null;
  if (invitation.clientId !== null) {
    const [client] = await db
      .select({ ulid: clients.ulid })
      .from(clients)
      .where(eq(clients.id, invitation.clientId))
      .limit(1);
    clientUlid = client?.ulid ?? null;
  }
  await inviteUser(
    ctx,
    {
      name: invitation.name ?? '',
      email: invitation.email,
      role: invitation.role,
      clientUlid: clientUlid ?? '',
    },
    // O convite novo mantém os módulos do anterior (ESPEC-FASE-5, P-D10).
    { keepModules: invitation.modules ?? null },
  );
  return { message: MESSAGES.invitationResent(invitation.email) };
}
