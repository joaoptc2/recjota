import 'server-only';
import { eq } from 'drizzle-orm';
import { isInvitationUsable } from '@/server/auth/tokens';
import type { RequestContext } from '@/server/authz/context';
import { invitationPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { invitations } from '@/server/db/schema';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { MESSAGES } from '../rules';

/**
 * Cancela um convite pendente (AUTH-037, AUTH-120): grava `revoked_at` e o
 * link passa a responder 404. Convite já aceito, cancelado ou vencido é
 * recusado com aviso — no Laravel era sobrescrito sem checar (AUTH-315).
 */
export async function revokeInvitation(
  ctx: RequestContext,
  invitationUlid: string,
): Promise<{ message: string }> {
  if (!isUlid(invitationUlid)) {
    throw new NotFoundError();
  }
  const db = getDb();
  const [invitation] = await db
    .select()
    .from(invitations)
    .where(eq(invitations.ulid, invitationUlid))
    .limit(1);
  if (invitation === undefined) {
    throw new NotFoundError();
  }
  assertCan(ctx, invitationPolicy, 'revoke', invitation);
  if (!isInvitationUsable(invitation)) {
    throw new DomainError(MESSAGES.invitationNotPending, {
      code: 'invitation_not_pending',
      status: 409,
    });
  }
  await db
    .update(invitations)
    .set({ revokedAt: new Date() })
    .where(eq(invitations.id, invitation.id));
  return { message: MESSAGES.invitationRevoked(invitation.email) };
}
