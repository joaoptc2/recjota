import 'server-only';
import { sql } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import { type AuthUser, toAuthUser } from '@/server/auth/auth-user';
import { hashPassword } from '@/server/auth/password';
import { RoleName, UserType } from '@/server/authz/roles';
import { withTransaction } from '@/server/db/client';
import { users } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { ROUTES } from '@/shared/routes';
import { firstOwnerSchema } from '@/shared/schemas/auth';
import { MESSAGES } from '../rules';

/**
 * Cria o primeiro proprietário (`/primeiro-acesso` e `npm run create-owner`),
 * só enquanto não existe **nenhuma** linha em `users`, contando as excluídas
 * (AUTH-099 a AUTH-103, AUTH-319). Existindo qualquer usuário → 404.
 *
 * Owner da agência, fuso padrão, pt_BR, ativo, e-mail verificado; senha com
 * no mínimo 10 caracteres (sem as demais regras do Password::defaults, como
 * no instalador). Este caso de uso não abre sessão: a tela `/primeiro-acesso`
 * (`createFirstOwnerAction`) já entra em seguida; o CLI só cria.
 */

/**
 * Trava de transação: dois envios simultâneos não criam dois proprietários. O importador do
 * Laravel (ARQUITETURA §31) segura a mesma enquanto grava: a tela de primeiro acesso aberta no
 * meio da importação espera e, depois do commit, encontra `users` com gente e recusa.
 */
export const FIRST_OWNER_LOCK = 7_401_002;

export async function createFirstOwner(
  input: unknown,
): Promise<{ user: AuthUser; message: string; redirectTo: string }> {
  const data = parseInput(firstOwnerSchema, input);
  const passwordHash = await hashPassword(data.password);

  const user = await withTransaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${FIRST_OWNER_LOCK})`);
    const result = await tx.execute<{ exists: boolean }>(
      sql`select exists(select 1 from ${users}) as "exists"`,
    );
    if (result.rows[0]?.exists) {
      throw new NotFoundError(MESSAGES.firstOwnerUnavailable);
    }
    const now = new Date();
    const [created] = await tx
      .insert(users)
      .values({
        name: data.name,
        email: data.email,
        password: passwordHash,
        type: UserType.Agency,
        role: RoleName.Owner,
        timezone: getEnv().AGENCY_DEFAULT_TIMEZONE,
        locale: 'pt_BR',
        isActive: true,
        emailVerifiedAt: now,
      })
      .returning();
    if (created === undefined) {
      throw new Error('Não foi possível gravar o proprietário.');
    }
    await auditModelChange(
      { model: 'User', event: 'created', subjectId: created.id, after: created },
      tx,
    );
    return toAuthUser(created);
  });

  return { user, message: MESSAGES.firstOwnerCreated, redirectTo: ROUTES.login };
}
