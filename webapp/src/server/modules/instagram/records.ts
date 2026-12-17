import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { socialAccounts } from '@/server/db/schema';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { SocialPlatform } from '@/shared/enums/social-platform';
import { accountAlreadyLinkedMessage } from '@/shared/rules/integrations';

export type SocialAccountRow = typeof socialAccounts.$inferSelect;

export const SOCIAL_ACCOUNT_NOT_FOUND =
  'Esta conta do Instagram não existe mais ou foi desconectada. Atualize a página para ver as contas atuais.';

/**
 * Conta social por ULID, **sem** escopo de tenant (a negativa vem da policy, 403); excluída
 * (desconectada) ou inexistente → 404 (INSTAGRAM-170).
 */
export async function findSocialAccountByUlid(
  ulid: unknown,
  db: DbOrTx = getDb(),
): Promise<SocialAccountRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(SOCIAL_ACCOUNT_NOT_FOUND);
  }
  const [account] = await db
    .select()
    .from(socialAccounts)
    .where(and(eq(socialAccounts.ulid, ulid), isNull(socialAccounts.deletedAt)))
    .limit(1);
  if (account === undefined) {
    throw new NotFoundError(SOCIAL_ACCOUNT_NOT_FOUND);
  }
  return account;
}

/**
 * Conta do Instagram a reconectar (`?conta=`): restrita ao cliente da URL e à plataforma;
 * de outro cliente, de outra plataforma, inexistente ou malformada → 404 (INSTAGRAM-027,
 * INSTAGRAM-165).
 */
export async function findAccountToReconnect(
  clientId: number,
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<SocialAccountRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(SOCIAL_ACCOUNT_NOT_FOUND);
  }
  const [account] = await db
    .select()
    .from(socialAccounts)
    .where(
      and(
        eq(socialAccounts.ulid, ulid),
        eq(socialAccounts.clientId, clientId),
        eq(socialAccounts.platform, SocialPlatform.Instagram),
        isNull(socialAccounts.deletedAt),
      ),
    )
    .limit(1);
  if (account === undefined) {
    throw new NotFoundError(SOCIAL_ACCOUNT_NOT_FOUND);
  }
  return account;
}

/**
 * A mesma conta do Instagram já pertence a outro cliente (`SocialAccountAlreadyLinked`,
 * INSTAGRAM-135, INSTAGRAM-355): o @ é o gravado na conta existente; o nome do outro cliente
 * nunca aparece.
 */
export class SocialAccountAlreadyLinkedError extends DomainError {
  constructor(handle: string) {
    super(accountAlreadyLinkedMessage(handle), {
      code: 'social_account_already_linked',
      status: 409,
    });
  }
}
