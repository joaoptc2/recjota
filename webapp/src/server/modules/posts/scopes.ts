import 'server-only';
import { and, between, eq, isNotNull, isNull, lte, ne, or, type SQL, sql } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { posts } from '@/server/db/schema';
import { ApprovalStatus, PostStatus } from '@/shared/enums';
import { LOCK_TTL_MINUTES, MAX_PUBLISH_ATTEMPTS } from '@/shared/rules/post-lifecycle';

/**
 * Escopos de consulta do model `Post` (POSTS-033) e o lock de publicação
 * (POSTS-030), para o motor de publicação da Fase C (agendadores
 * `despachar-publicacoes` e `checar-containers`). São condições SQL para
 * somar ao `tenantScope(ctx, posts.clientId)` do chamador (no worker,
 * `systemContext()`), sempre com `posts.deleted_at is null`.
 */

const lockCutoff = (now: Date) => new Date(now.getTime() - LOCK_TTL_MINUTES * 60_000);

export const postScopes = Object.freeze({
  /** Não excluído (soft delete). */
  notDeleted: (): SQL => isNull(posts.deletedAt),

  /** Aprovado ou agendado com `scheduled_at` vencido. */
  due: (now: Date): SQL =>
    and(
      or(eq(posts.status, PostStatus.Approved), eq(posts.status, PostStatus.Scheduled)),
      isNotNull(posts.scheduledAt),
      lte(posts.scheduledAt, now),
    ) as SQL,

  /** Falhou de forma transitória, com tentativa sobrando e o retry vencido. */
  retryDue: (now: Date): SQL =>
    and(
      eq(posts.status, PostStatus.Failed),
      eq(posts.lastErrorIsPermanent, false),
      lte(posts.publishAttempts, MAX_PUBLISH_ATTEMPTS),
      isNotNull(posts.nextAttemptAt),
      lte(posts.nextAttemptAt, now),
      or(isNull(posts.scheduledAt), lte(posts.scheduledAt, now)),
    ) as SQL,

  /** Publicando sem container e sem post externo (processo morto no meio). */
  stuckPublishing: (): SQL =>
    and(
      eq(posts.status, PostStatus.Publishing),
      isNull(posts.externalContainerId),
      isNull(posts.externalPostId),
    ) as SQL,

  /** O que o despachante enfileira: vencido, retry vencido ou preso. */
  eligibleForPublishing: (now: Date): SQL =>
    or(postScopes.due(now), postScopes.retryDue(now), postScopes.stuckPublishing()) as SQL,

  /**
   * O que o despachante enfileiraria agora ou mais tarde: aprovado ou agendado com data (vencida
   * ou não), falho transitório com tentativa sobrando e o retry marcado, ou preso em "Publicando"
   * — o `eligibleForPublishing` sem o limite da data. Para o `cli posts:cancel`: depois de
   * restaurar um backup ou de recomeçar a importação, um post que já está no Instagram pode
   * voltar agendado para uma data que ainda não chegou.
   */
  pendingPublication: (): SQL =>
    or(
      and(
        or(eq(posts.status, PostStatus.Approved), eq(posts.status, PostStatus.Scheduled)),
        isNotNull(posts.scheduledAt),
      ),
      and(
        eq(posts.status, PostStatus.Failed),
        eq(posts.lastErrorIsPermanent, false),
        lte(posts.publishAttempts, MAX_PUBLISH_ATTEMPTS),
        isNotNull(posts.nextAttemptAt),
      ),
      postScopes.stuckPublishing(),
    ) as SQL,

  /**
   * A aprovação deixa publicar (POSTS-029, INSTAGRAM-055): não exigida, ou aprovada a versão atual.
   * No SQL, antes do limite do despachante: os posts com a aprovação de outra versão (os presos do
   * Laravel, INSTAGRAM-228) não ocupam as vagas da passada dos que podem sair.
   */
  approvalAllowsPublishing: (): SQL =>
    or(
      eq(posts.approvalStatus, ApprovalStatus.NotRequired),
      eq(posts.approvedVersion, posts.currentVersion),
    ) as SQL,

  /** O contrário: aprovação exigida e de outra versão (ou nenhuma versão aprovada). */
  approvalOfOtherVersion: (): SQL =>
    and(
      ne(posts.approvalStatus, ApprovalStatus.NotRequired),
      or(isNull(posts.approvedVersion), ne(posts.approvedVersion, posts.currentVersion)),
    ) as SQL,

  /** Sem lock ou com lock de 15 min ou mais. */
  unlocked: (now: Date): SQL =>
    or(isNull(posts.lockedAt), lte(posts.lockedAt, lockCutoff(now))) as SQL,

  /** Publicando com container criado e ainda sem post externo. */
  awaitingContainer: (): SQL =>
    and(
      eq(posts.status, PostStatus.Publishing),
      isNotNull(posts.externalContainerId),
      isNull(posts.externalPostId),
    ) as SQL,

  /** Aguardando o cliente. */
  awaitingApproval: (): SQL => eq(posts.status, PostStatus.AwaitingClient),

  /** `scheduled_at` entre as duas datas (inclusive). */
  between: (from: Date, to: Date): SQL => between(posts.scheduledAt, from, to),
});

/**
 * Lock pessimista contra publicação dupla (`acquirePublishLock`): UPDATE
 * condicional sem escopo de tenant (o motor roda com `systemContext()`),
 * que só grava se o post estiver sem lock (ou com lock vencido). Verdadeiro
 * só se exatamente uma linha mudou: dois processos ao mesmo tempo nunca
 * ganham os dois.
 */
export async function acquirePublishLock(
  db: DbOrTx,
  postId: number,
  userId: number | null,
  now: Date = new Date(),
): Promise<boolean> {
  const result = await db
    .update(posts)
    .set({ lockedAt: now, lockedBy: userId })
    .where(and(eq(posts.id, postId), postScopes.unlocked(now)));
  return result.rowCount === 1;
}

/** Renova o lock (`touchPublishLock`) durante uma etapa longa. */
export async function touchPublishLock(
  db: DbOrTx,
  postId: number,
  now: Date = new Date(),
): Promise<void> {
  await db.update(posts).set({ lockedAt: now }).where(eq(posts.id, postId));
}

/** Solta o lock (`releasePublishLock`). */
export async function releasePublishLock(db: DbOrTx, postId: number): Promise<void> {
  await db.update(posts).set({ lockedAt: null, lockedBy: null }).where(eq(posts.id, postId));
}

/** Conta com o filtro (usado nos testes e na tela de saúde). */
export async function countPostsWhere(db: DbOrTx, condition: SQL): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(posts)
    .where(and(condition, isNull(posts.deletedAt)));
  return row?.total ?? 0;
}
