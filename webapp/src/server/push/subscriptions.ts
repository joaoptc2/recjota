import 'server-only';
import { and, asc, eq, gt, inArray, notInArray, sql } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { pushSubscriptions, sessions } from '@/server/db/schema';

/**
 * Inscrições de Web Push (`push_subscriptions`): uma por navegador/aparelho,
 * sempre do próprio usuário (tabela sem policy: toda leitura e gravação filtra
 * pelo `user_id` de quem está logado, ou é do worker) e **presa à sessão** em
 * que foi ativada (`session_id`, cascade, PUSH-SESSAO): sair, redefinir a
 * senha, a sessão vencida apagada na validação e outra pessoa entrando no
 * mesmo navegador apagam a inscrição junto; a de sessão vencida ainda não
 * apagada não conta nem recebe (o worker a apaga).
 */

/** A sessão da inscrição ainda vale (o mesmo corte de `validateSessionToken`). */
const sessionAlive = gt(sessions.expiresAt, sql`now()`);

/** Teto de aparelhos por pessoa: os mais antigos (menos usados) saem primeiro. */
export const PUSH_SUBSCRIPTIONS_PER_USER = 20;

export interface SubscriptionInput {
  /** Sessão de quem ativou (a inscrição morre com ela). */
  sessionId: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  expiresAt: Date | null;
  userAgent: string | null;
}

/**
 * Grava (ou passa para este usuário e esta sessão) a inscrição do aparelho. O
 * endereço é único: o mesmo navegador usado por outra pessoa passa a avisar
 * quem ativou por último — o aviso não vai para quem não usa mais o aparelho.
 */
export async function upsertSubscription(
  db: DbOrTx,
  userId: number,
  input: SubscriptionInput,
): Promise<void> {
  await db
    .insert(pushSubscriptions)
    .values({ userId, ...input })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId,
        sessionId: input.sessionId,
        p256dh: input.p256dh,
        auth: input.auth,
        expiresAt: input.expiresAt,
        userAgent: input.userAgent,
        updatedAt: sql`now()`,
      },
    });
  const keep = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(
      sql`coalesce(${pushSubscriptions.lastUsedAt}, ${pushSubscriptions.updatedAt}) desc`,
      sql`${pushSubscriptions.id} desc`,
    )
    .limit(PUSH_SUBSCRIPTIONS_PER_USER);
  if (keep.length === PUSH_SUBSCRIPTIONS_PER_USER) {
    await db.delete(pushSubscriptions).where(
      and(
        eq(pushSubscriptions.userId, userId),
        notInArray(
          pushSubscriptions.id,
          keep.map((row) => row.id),
        ),
      ),
    );
  }
}

/** Apaga a inscrição deste aparelho, se for do usuário. Devolve se havia. */
export async function deleteSubscription(
  db: DbOrTx,
  userId: number,
  endpoint: string,
): Promise<boolean> {
  const removed = await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
    .returning({ id: pushSubscriptions.id });
  return removed.length > 0;
}

/**
 * Este navegador (endereço) recebe os avisos de quem está logado? Só se a
 * inscrição for do mesmo usuário. Se ela estava presa a outra sessão dele
 * (o cookie antigo sumiu deste navegador sem "Sair" e a pessoa entrou de
 * novo), passa para a sessão atual: é o mesmo navegador e a mesma pessoa, e
 * a sessão antiga não volta mais a este aparelho.
 */
export async function claimOwnSubscription(
  db: DbOrTx,
  userId: number,
  sessionId: number,
  endpoint: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: pushSubscriptions.id, sessionId: pushSubscriptions.sessionId })
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
    .limit(1);
  if (row === undefined) {
    return false;
  }
  if (row.sessionId !== sessionId) {
    await db
      .update(pushSubscriptions)
      .set({ sessionId, updatedAt: sql`now()` })
      .where(eq(pushSubscriptions.id, row.id));
  }
  return true;
}

/**
 * Aparelhos do usuário, com `alive` = a sessão da inscrição ainda vale (o
 * worker manda só para esses e apaga os outros).
 */
export async function subscriptionsOf(userId: number, db: DbOrTx = getDb()) {
  return db
    .select({
      id: pushSubscriptions.id,
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
      alive: sql<boolean>`${sessionAlive}`,
    })
    .from(pushSubscriptions)
    .innerJoin(sessions, eq(sessions.id, pushSubscriptions.sessionId))
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(asc(pushSubscriptions.id));
}

/** Quem destes usuários tem ao menos um aparelho inscrito numa sessão que ainda vale. */
export async function usersWithSubscriptions(
  userIds: readonly number[],
  db: DbOrTx = getDb(),
): Promise<Set<number>> {
  if (userIds.length === 0) {
    return new Set();
  }
  const rows = await db
    .selectDistinct({ userId: pushSubscriptions.userId })
    .from(pushSubscriptions)
    .innerJoin(sessions, eq(sessions.id, pushSubscriptions.sessionId))
    .where(and(inArray(pushSubscriptions.userId, [...new Set(userIds)]), sessionAlive));
  return new Set(rows.map((row) => row.userId));
}
