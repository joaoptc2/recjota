import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { socialAccountPolicy } from '@/server/authz/policies/social-account';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { clients, socialAccounts } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { createLogger } from '@/server/lib/logger';
import { accountDisconnectedMessage } from '@/shared/rules/integrations';
import { accountHandle } from '@/shared/rules/posts';
import { findSocialAccountByUlid, SOCIAL_ACCOUNT_NOT_FOUND } from '../records';

/**
 * "Desconectar" uma conta do Instagram (não existia no Laravel, INSTAGRAM-383; decisão
 * registrada na ARQUITETURA, seção 24): `delete` na conta (agência com `integrations.manage`
 * que alcança o cliente). Na mesma transação, com a linha travada: o token e o refresh token
 * são apagados (nada de acesso guardado) e a conta é excluída (soft delete), auditada como
 * `deleted` com quem desconectou. Os posts continuam apontando para ela (histórico); o motor
 * (passo C2) trata conta excluída como "sem conta vinculada" (INSTAGRAM-229). Conectar a mesma
 * conta de novo — neste ou em outro cliente — restaura o registro (`persistInstagramConnection`).
 */
export async function disconnectInstagramAccount(
  ctx: RequestContext,
  input: { accountUlid: unknown },
  now: Date = new Date(),
): Promise<{ message: string; clientUlid: string }> {
  const account = await findSocialAccountByUlid(input.accountUlid);
  assertCan(ctx, socialAccountPolicy, 'delete', account);

  return withTransaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(socialAccounts)
      .where(and(eq(socialAccounts.id, account.id), isNull(socialAccounts.deletedAt)))
      .for('update')
      .limit(1);
    if (locked === undefined) {
      // Desconectada por outra pessoa entre a leitura e a trava (duplo clique, duas abas).
      throw new NotFoundError(SOCIAL_ACCOUNT_NOT_FOUND);
    }
    const [client] = await tx
      .select({ name: clients.name, ulid: clients.ulid })
      .from(clients)
      .where(eq(clients.id, locked.clientId))
      .limit(1);
    await tx
      .update(socialAccounts)
      .set({ deletedAt: now, accessToken: null, refreshToken: null, updatedAt: now })
      .where(eq(socialAccounts.id, locked.id));
    await auditModelChange(
      {
        model: 'SocialAccount',
        event: 'deleted',
        subjectId: locked.id,
        before: locked,
        causer: ctx,
      },
      tx,
    );
    createLogger({ module: 'instagram' }).info(
      { client_id: locked.clientId, conta: accountHandle(locked), user_id: ctx.user?.id ?? null },
      'Instagram: conta desconectada',
    );
    return {
      message: accountDisconnectedMessage(accountHandle(locked), client?.name ?? 'o cliente'),
      clientUlid: client?.ulid ?? '',
    };
  });
}
