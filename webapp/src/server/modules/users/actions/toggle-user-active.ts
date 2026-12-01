import 'server-only';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import { type AuthUser, toAuthUser } from '@/server/auth/auth-user';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { userPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { RoleName } from '@/server/authz/roles';
import { linkedClientIds } from '@/server/authz/tenancy';
import { withTransaction } from '@/server/db/client';
import { users } from '@/server/db/schema';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { MESSAGES } from '../rules';

/**
 * Desativa/reativa um usuário da agência (ToggleUserActive do Laravel,
 * AUTH-046 a AUTH-050, AUTH-056). Só alterna `is_active`; nada é apagado.
 * - ninguém altera o próprio estado;
 * - desativar owner ativo exige ser owner, e o último owner ativo nunca é
 *   desativado (reativar owner não tem restrição);
 * - autoriza `update` no alvo (UserPolicy) e audita com antes/depois.
 *
 * A sessão aberta do desativado cai na requisição seguinte, com o aviso
 * "Sua conta foi desativada" (AUTH-012, AUTH-208).
 */

/** Trava de transação que serializa as mudanças de ativação (regra do último owner). */
const OWNER_GUARD_LOCK = 7_401_001;

export async function toggleUserActive(
  ctx: RequestContext,
  targetUlid: string,
): Promise<{ user: AuthUser; message: string }> {
  const actor = requireContextUser(ctx);
  if (!isUlid(targetUlid)) {
    throw new NotFoundError(MESSAGES.userNotFound);
  }

  return withTransaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${OWNER_GUARD_LOCK})`);
    const [target] = await tx
      .select()
      .from(users)
      .where(and(eq(users.ulid, targetUlid), eq(users.type, 'agency'), isNull(users.deletedAt)))
      .limit(1);
    if (target === undefined) {
      throw new NotFoundError(MESSAGES.userNotFound);
    }

    assertCan(ctx, userPolicy, 'update', {
      id: target.id,
      type: target.type,
      clientIds: await linkedClientIds(target.id, tx),
    });

    if (target.id === actor.id) {
      throw new DomainError(MESSAGES.cannotToggleSelf, { code: 'cannot_toggle_self', status: 422 });
    }

    if (target.isActive && target.role === RoleName.Owner) {
      if (actor.role !== RoleName.Owner) {
        throw new DomainError(MESSAGES.onlyOwnerDeactivatesOwner, {
          code: 'only_owner_deactivates_owner',
          status: 403,
        });
      }
      const [otherOwner] = await tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            ne(users.id, target.id),
            eq(users.isActive, true),
            eq(users.role, RoleName.Owner),
            isNull(users.deletedAt),
          ),
        )
        .limit(1);
      if (otherOwner === undefined) {
        throw new DomainError(MESSAGES.lastActiveOwner, { code: 'last_active_owner', status: 422 });
      }
    }

    const [updated] = await tx
      .update(users)
      .set({ isActive: !target.isActive })
      .where(eq(users.id, target.id))
      .returning();
    if (updated === undefined) {
      throw new NotFoundError(MESSAGES.userNotFound);
    }
    await auditModelChange(
      {
        model: 'User',
        event: 'updated',
        subjectId: target.id,
        before: target,
        after: updated,
        causer: ctx,
      },
      tx,
    );

    return {
      user: toAuthUser(updated),
      message: updated.isActive
        ? MESSAGES.userReactivated(updated.name)
        : MESSAGES.userDeactivated(updated.name),
    };
  });
}
