import 'server-only';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import { sessions } from '@/server/db/schema';
import { DomainError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import { getPushConfig } from '@/server/push/config';
import {
  claimOwnSubscription,
  deleteSubscription,
  upsertSubscription,
} from '@/server/push/subscriptions';
import { PUSH_MESSAGES } from '@/shared/rules/push';
import { pushEndpointSchema, pushSubscriptionSchema } from '@/shared/schemas/push';

/**
 * Inscrever e cancelar os avisos deste aparelho (Web Push). Qualquer usuário
 * ativo logado — da agência ou do cliente — cuida só das próprias inscrições:
 * a tabela `push_subscriptions` não tem policy (sempre do próprio usuário,
 * `TABLES_WITHOUT_POLICY`), e toda leitura e gravação filtra pelo `user_id`
 * de quem está logado. O endereço e as chaves vêm do navegador e passam pelo
 * Zod (serviço de push conhecido, chaves no formato certo). A inscrição fica
 * presa à sessão do navegador (`sessionId`, PUSH-SESSAO): ela morre com a
 * sessão (sair, redefinir a senha, vencer, outra pessoa entrar no navegador).
 */

/** Sessão de quem age, como as Server Actions a leem do cookie. */
export interface PushSessionMeta {
  sessionId: number;
  userAgent?: string | null;
}

/**
 * A sessão é deste usuário e ainda vale? Trava a linha (`FOR KEY SHARE`, a
 * mesma da chave estrangeira) até o fim da transação: um "Sair" no mesmo
 * instante espera, em vez de a gravação cair na chave estrangeira (erro 500).
 */
async function lockLiveSession(db: DbOrTx, userId: number, sessionId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(sessions.userId, userId),
        gt(sessions.expiresAt, sql`now()`),
      ),
    )
    .limit(1)
    .for('key share');
  return row !== undefined;
}

function requireUser(ctx: RequestContext): number {
  if (ctx.user === null) {
    throw new ForbiddenError();
  }
  return ctx.user.id;
}

function invalid(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): never {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? '_form');
    fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
  }
  const first = error.issues[0]?.message ?? PUSH_MESSAGES.failed;
  throw new ValidationError(fieldErrors, first);
}

export async function subscribeToPush(
  ctx: RequestContext,
  input: unknown,
  meta: PushSessionMeta,
): Promise<void> {
  const userId = requireUser(ctx);
  if (!getPushConfig().enabled) {
    throw new DomainError(
      ctx.user?.type === 'client'
        ? PUSH_MESSAGES.unavailablePortal
        : PUSH_MESSAGES.unavailableAgency,
      { status: 409, code: 'push_disabled' },
    );
  }
  const parsed = pushSubscriptionSchema.safeParse(input);
  if (!parsed.success) {
    invalid(parsed.error);
  }
  const data = parsed.data;
  const userAgent = meta.userAgent ?? null;
  await withTransaction(async (tx) => {
    if (!(await lockLiveSession(tx, userId, meta.sessionId))) {
      throw new DomainError(PUSH_MESSAGES.sessionEnded, {
        status: 409,
        code: 'push_session_ended',
      });
    }
    await upsertSubscription(tx, userId, {
      sessionId: meta.sessionId,
      endpoint: data.endpoint,
      p256dh: data.p256dh,
      auth: data.auth,
      expiresAt: data.expirationTime ? new Date(data.expirationTime) : null,
      userAgent: userAgent === null ? null : userAgent.slice(0, 255),
    });
  });
}

export async function unsubscribeFromPush(
  ctx: RequestContext,
  input: unknown,
): Promise<{ removed: boolean }> {
  const userId = requireUser(ctx);
  const parsed = pushEndpointSchema.safeParse(input);
  if (!parsed.success) {
    // Endereço que nunca poderia ter sido gravado: nada a apagar.
    return { removed: false };
  }
  return { removed: await deleteSubscription(getDb(), userId, parsed.data.endpoint) };
}

/**
 * A inscrição deste navegador é de quem está logado? Não sendo (de outra
 * pessoa, ou apagada com a sessão em que foi ativada), o botão cancela a
 * inscrição no navegador e mostra "desativado". Sendo dele, mas presa a outra
 * sessão sua, passa para a atual (`claimOwnSubscription`).
 */
export async function getPushSubscriptionStatus(
  ctx: RequestContext,
  input: unknown,
  meta: Pick<PushSessionMeta, 'sessionId'>,
): Promise<{ subscribed: boolean }> {
  const userId = requireUser(ctx);
  const parsed = pushEndpointSchema.safeParse(input);
  if (!parsed.success) {
    return { subscribed: false };
  }
  const endpoint = parsed.data.endpoint;
  return withTransaction(async (tx) => {
    if (!(await lockLiveSession(tx, userId, meta.sessionId))) {
      return { subscribed: false };
    }
    return { subscribed: await claimOwnSubscription(tx, userId, meta.sessionId, endpoint) };
  });
}
