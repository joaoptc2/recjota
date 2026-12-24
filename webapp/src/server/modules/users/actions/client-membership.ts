import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { clientPolicy, userPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { RoleName } from '@/server/authz/roles';
import { linkedClientIds } from '@/server/authz/tenancy';
import { type DbOrTx, withTransaction } from '@/server/db/client';
import { clientUser, MorphType, users } from '@/server/db/schema';
import { DomainError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import {
  revokedPublicLinksTotal,
  revokePublicLinksOfEmail,
} from '@/server/modules/public-links/revoke';
import { clientMemberSchema } from '@/shared/schemas/users';
import { MESSAGES, revokedLinksNoun } from '../rules';

/**
 * Dar e tirar acesso de alguém a um cliente (`client_user`). No Laravel o
 * vínculo só nascia no aceite do convite (AUTH-221, AUTH-312) e a
 * `ClientPolicy::manageTeam` existia sem tela; aqui ela é a regra:
 * `clients.manage_team` (owner, admin, gestor) ou `users.manage` (owner,
 * admin, client_admin) no cliente, e quem age precisa enxergar a pessoa
 * (UserPolicy `view`: um gestor só vê quem divide cliente com ele).
 *
 * - Vincular: só alguém da equipe da agência com papel gestor ou criador
 *   (owner/admin já enxergam todos os clientes); o papel do vínculo é o
 *   papel global, como no aceite do convite (AUTH-033). Usuário do cliente
 *   entra por convite.
 * - Remover: qualquer vinculado, menos a si mesmo. O acesso some na
 *   requisição seguinte (o contexto é montado a cada requisição), e na mesma
 *   transação os links de aprovação ainda válidos enviados ao e-mail da
 *   pessoa **para este cliente** (post e lote) são revogados: quem foi
 *   removido não abre nem decide pelo link do e-mail (divergência de
 *   segurança do Laravel, APROVACAO-329). Os links do mesmo e-mail em outro
 *   cliente continuam valendo.
 * - Os dois gravam na auditoria do cliente (`member_added`/`member_removed`):
 *   no Laravel o pivot não era auditado (AUTH-313); aqui é decisão de acesso.
 */

async function loadTarget(tx: DbOrTx, ulid: string) {
  if (!isUlid(ulid)) {
    return undefined;
  }
  const [target] = await tx
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      type: users.type,
      role: users.role,
    })
    .from(users)
    .where(and(eq(users.ulid, ulid), isNull(users.deletedAt)))
    .limit(1);
  return target;
}

export async function linkUserToClient(
  ctx: RequestContext,
  clientUlid: string,
  input: unknown,
): Promise<{ message: string }> {
  return withTransaction(async (tx) => {
    const client = await findClientByUlid(clientUlid, tx);
    assertCan(ctx, clientPolicy, 'manageTeam', client);
    const data = parseInput(clientMemberSchema, input);
    const target = await loadTarget(tx, data.userUlid);
    if (
      target === undefined ||
      target.type !== 'agency' ||
      (target.role !== RoleName.Gestor && target.role !== RoleName.Criador)
    ) {
      throw ValidationError.field('userUlid', MESSAGES.memberNotLinkable);
    }
    assertCan(ctx, userPolicy, 'view', {
      id: target.id,
      type: target.type,
      clientIds: await linkedClientIds(target.id, tx),
    });
    const inserted = await tx
      .insert(clientUser)
      .values({ clientId: client.id, userId: target.id, role: target.role })
      .onConflictDoNothing({ target: [clientUser.clientId, clientUser.userId] })
      .returning({ id: clientUser.id });
    if (inserted.length === 0) {
      throw new DomainError(MESSAGES.memberAlreadyLinked(target.name), {
        code: 'member_already_linked',
        status: 409,
      });
    }
    await recordActivity(
      {
        logName: 'Client',
        description: 'Acesso ao cliente concedido',
        event: 'member_added',
        subject: { type: MorphType.Client, id: client.id },
        causerId: ctx.user?.id ?? null,
        properties: { user_id: target.id, role: target.role },
      },
      tx,
    );
    return { message: MESSAGES.memberLinked(target.name, client.name) };
  });
}

export async function unlinkUserFromClient(
  ctx: RequestContext,
  clientUlid: string,
  userUlid: string,
  now: Date = new Date(),
): Promise<{ message: string; revokedLinks: number }> {
  const actor = requireContextUser(ctx);
  return withTransaction(async (tx) => {
    const client = await findClientByUlid(clientUlid, tx);
    assertCan(ctx, clientPolicy, 'manageTeam', client);
    const target = await loadTarget(tx, userUlid);
    if (target === undefined) {
      throw new NotFoundError(MESSAGES.memberNotLinked);
    }
    const [link] = await tx
      .select({ id: clientUser.id, role: clientUser.role })
      .from(clientUser)
      .where(and(eq(clientUser.clientId, client.id), eq(clientUser.userId, target.id)))
      .limit(1);
    if (link === undefined) {
      throw new NotFoundError(MESSAGES.memberNotLinked);
    }
    assertCan(ctx, userPolicy, 'view', {
      id: target.id,
      type: target.type,
      clientIds: await linkedClientIds(target.id, tx),
    });
    if (target.id === actor.id) {
      throw new DomainError(MESSAGES.cannotUnlinkSelf, { code: 'cannot_unlink_self', status: 422 });
    }
    await tx.delete(clientUser).where(eq(clientUser.id, link.id));
    const revoked = await revokePublicLinksOfEmail(tx, {
      email: target.email,
      clientIds: [client.id],
      now,
    });
    const revokedLinks = revokedPublicLinksTotal(revoked);
    await recordActivity(
      {
        logName: 'Client',
        description: 'Acesso ao cliente removido',
        event: 'member_removed',
        subject: { type: MorphType.Client, id: client.id },
        causerId: actor.id,
        properties: { user_id: target.id, role: link.role },
      },
      tx,
    );
    return {
      message:
        target.type === 'client' || revokedLinks > 0
          ? MESSAGES.memberUnlinkedWithLinks(target.name, client.name, revokedLinksNoun(revoked))
          : MESSAGES.memberUnlinked(target.name, client.name),
      revokedLinks,
    };
  });
}
