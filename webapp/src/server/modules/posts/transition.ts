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

/** Container do Instagram e o que vem com ele (`publish_meta`: filhos do carrossel). */
export function clearedContainerColumns(): Partial<typeof posts.$inferInsert> {
  return {
    externalContainerId: null,
    containerCreatedAt: null,
    containerNextCheckAt: null,
    publishMeta: null,
  };
}

/**
 * Colunas da falha de publicação zeradas quando o post sai de "Falhou" (POSTS-340). Com
 * `keepContainer`, o container mantido por uma falha transitória no `media_publish` fica
 * (`external_container_id`, `container_created_at`, `publish_meta`): o reagendamento só muda
 * a data, o conteúdo do container continua o do post, e o motor o reaproveita reconsultando o
 * status — que para em PUBLISHED se a Meta publicou apesar do erro (INSTAGRAM-090). Zerar aqui
 * levaria a um container novo e a um segundo `media_publish`: o post em dobro no perfil.
 */
export function clearedFailureColumns(
  options: { keepContainer?: boolean } = {},
): Partial<typeof posts.$inferInsert> {
  return {
    publishAttempts: 0,
    nextAttemptAt: null,
    lastError: null,
    lastErrorIsPermanent: false,
    lockedAt: null,
    lockedBy: null,
    ...(options.keepContainer === true
      ? { containerNextCheckAt: null }
      : clearedContainerColumns()),
  };
}

/**
 * O post "Falhou" ainda tem o container que o tratador manteve (falha transitória na etapa
 * `publish`, INSTAGRAM-104 — inclusive a 6ª sem resposta, que esgotou: `publishOutcomeUnknown`;
 * ou a reconsulta desse container que caiu, ou a conta que deixou de valer antes dela)? O
 * tratador só o mantém nesses casos, então o container presente basta. Reagendar (calendário) o mantém:
 * dentro das 24 h o motor o reconsulta e para em PUBLISHED; a validade é conferida pelo motor
 * na hora de rodar (`enterPublishing`, INSTAGRAM-225), não no reagendamento.
 */
export function keepsFailedContainer(
  post: Pick<PostRow, 'externalContainerId' | 'externalPostId'>,
): boolean {
  return post.externalContainerId !== null && post.externalPostId === null;
}
