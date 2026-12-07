import 'server-only';
import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { posts } from '@/server/db/schema';
import { InvalidStateTransition } from '@/server/lib/errors';
import { PostStatus } from '@/shared/enums';
import type { PostRow } from './records';

/**
 * Único caminho para mudar o status de um post (`Post::transitionTo`,
 * POSTS-017): confere a máquina de estados (transição ilegal lança
 * `InvalidStateTransition`, 409, com mensagem em pt-BR) e grava com UPDATE
 * condicional ao status lido — se outro processo mudou o status no meio, a
 * gravação não acontece e o erro diz para atualizar a página. Diferença do
 * Laravel: lá `transitionTo` só atribuía e quem chamava salvava; aqui a
 * transição já grava (com as demais colunas de `changes`, na mesma linha).
 */
export async function transitionPost(
  db: DbOrTx,
  post: Pick<PostRow, 'id' | 'status'>,
  to: PostStatus,
  changes: Partial<Omit<typeof posts.$inferInsert, 'id' | 'status'>> = {},
): Promise<PostRow> {
  PostStatus.assertCanTransitionTo(post.status, to);
  const [updated] = await db
    .update(posts)
    .set({ ...changes, status: to })
    .where(and(eq(posts.id, post.id), eq(posts.status, post.status)))
    .returning();
  if (updated === undefined) {
    throw new InvalidStateTransition(
      post.status,
      to,
      'O status deste post mudou enquanto você trabalhava nele. Atualize a página para ver o status atual e tente de novo.',
    );
  }
  return updated;
}

/** Colunas da falha de publicação zeradas quando o post sai de "Falhou" (POSTS-340). */
export function clearedFailureColumns(): Partial<typeof posts.$inferInsert> {
  return {
    publishAttempts: 0,
    nextAttemptAt: null,
    lastError: null,
    lastErrorIsPermanent: false,
    lockedAt: null,
    lockedBy: null,
    externalContainerId: null,
    containerCreatedAt: null,
    containerNextCheckAt: null,
    publishMeta: null,
  };
}
