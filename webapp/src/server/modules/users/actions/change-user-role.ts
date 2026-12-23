import 'server-only';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { FORBIDDEN_MESSAGE } from '@/server/authz/policy';
import { RoleName } from '@/server/authz/roles';
import { linkedClientIds } from '@/server/authz/tenancy';
import { withTransaction } from '@/server/db/client';
import { clientUser, MorphType, users } from '@/server/db/schema';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { revokePublicLinksOfEmail } from '@/server/modules/public-links/revoke';
import { changeUserRoleSchema } from '@/shared/schemas/users';
import { canChangeRoleOf } from '../role-change';
import { MESSAGES, OWNER_GUARD_LOCK, revokedLinksNoun } from '../rules';

/**
 * Muda o papel global de um usuário (tela nova: no Laravel não havia como,
 * AUTH-312; decisão em docs/ARQUITETURA.md, "Fase B — clientes e usuários"):
 * - só owner/admin da agência, com UserPolicy `update` no alvo
 *   (`canChangeRoleOf`): o aprovador do cliente tem `users.manage` e passaria
 *   na policy, mas não muda o papel de colegas (decisão da agência);
 * - ninguém muda o próprio papel;
 * - o papel continua do mesmo tipo do usuário (agência ↔ agência, cliente ↔
 *   cliente): o tipo decide a área (painel × portal);
 * - dar ou tirar o papel de proprietário só por quem é proprietário (como
 *   "só o owner convida owner", AUTH-038, e "só o owner desativa owner",
 *   AUTH-048), e o último proprietário ativo nunca perde o papel (mesma
 *   trava de transação da desativação);
 * - o papel dos vínculos em `client_user` acompanha o papel global (ele
 *   escolhe os destinatários: aprovadores, gestores, AUTH-069);
 * - o aprovador (`client_admin`) que passa a outro papel perde, na mesma
 *   transação, os links de aprovação ainda válidos enviados ao e-mail dele em
 *   todos os clientes a que está vinculado (post e lote): o visualizador não
 *   decide, nem pelo link que já recebeu (divergência de segurança do Laravel,
 *   APROVACAO-329);
 * - grava na auditoria um registro explícito `role_changed` com o papel
 *   antes e depois (no Laravel a atribuição de papel não era auditada,
 *   AUTH-313; aqui a troca é decisão de segurança e fica registrada).
 */
export async function changeUserRole(
  ctx: RequestContext,
  targetUlid: string,
  input: unknown,
  now: Date = new Date(),
): Promise<{ message: string; changed: boolean }> {
  const actor = requireContextUser(ctx);
  if (!isUlid(targetUlid)) {
    throw new NotFoundError(MESSAGES.userNotFound);
  }
  const data = parseInput(changeUserRoleSchema, input);

  return withTransaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${OWNER_GUARD_LOCK})`);
    const [target] = await tx
      .select()
      .from(users)
      .where(and(eq(users.ulid, targetUlid), isNull(users.deletedAt)))
      .limit(1);
    if (target === undefined) {
      throw new NotFoundError(MESSAGES.userNotFound);
    }
    const targetRecord = {
      id: target.id,
      type: target.type,
      clientIds: await linkedClientIds(target.id, tx),
    };
    if (!canChangeRoleOf(ctx, targetRecord)) {
      throw new ForbiddenError(FORBIDDEN_MESSAGE, { details: { action: 'changeRole' } });
    }
    if (target.id === actor.id) {
      throw new DomainError(MESSAGES.cannotChangeOwnRole, {
        code: 'cannot_change_own_role',
        status: 422,
      });
    }
    if (RoleName.userType(data.role) !== target.type) {
      throw ValidationError.field('role', MESSAGES.roleOutsideUserType(target.type));
    }
    if (target.role === data.role) {
      return {
        message: MESSAGES.roleUnchanged(target.name, RoleName.label(data.role)),
        changed: false,
      };
    }
    if (
      (data.role === RoleName.Owner || target.role === RoleName.Owner) &&
      actor.role !== RoleName.Owner
    ) {
      throw new DomainError(MESSAGES.onlyOwnerManagesOwner, {
        code: 'only_owner_manages_owner',
        status: 403,
      });
    }
    if (target.role === RoleName.Owner && target.isActive) {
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
        throw new DomainError(MESSAGES.lastActiveOwnerRole, {
          code: 'last_active_owner',
          status: 422,
        });
      }
    }

    await tx.update(users).set({ role: data.role }).where(eq(users.id, target.id));
    // Quem chega aqui enxerga todos os clientes (canChangeRoleOf): trocar o
    // papel de todos os vínculos do alvo não alcança cliente alheio.
    const links = await tx
      .update(clientUser)
      .set({ role: data.role })
      .where(eq(clientUser.userId, target.id))
      .returning({ clientId: clientUser.clientId });
    const leavesApprover =
      target.role === RoleName.ClientAdmin && data.role !== RoleName.ClientAdmin;
    const revokedLinks = leavesApprover
      ? await revokePublicLinksOfEmail(tx, {
          email: target.email,
          clientIds: links.map((link) => link.clientId),
          now,
        })
      : null;
    await recordActivity(
      {
        logName: 'User',
        description: 'Papel alterado',
        event: 'role_changed',
        subject: { type: MorphType.User, id: target.id },
        causerId: actor.id,
        properties: { attributes: { role: data.role }, old: { role: target.role } },
      },
      tx,
    );
    return {
      message: revokedLinks
        ? MESSAGES.roleChangedLinksRevoked(
            target.name,
            RoleName.label(data.role),
            revokedLinksNoun(revokedLinks),
          )
        : MESSAGES.roleChanged(target.name, RoleName.label(data.role)),
      changed: true,
    };
  });
}
