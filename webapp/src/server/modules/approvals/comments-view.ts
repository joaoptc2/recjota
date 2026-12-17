import 'server-only';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { comments, MorphType, users } from '@/server/db/schema';
import type { MagicLinkComment } from '@/shared/approvals-view';
import { formatDateTimeIn } from '@/shared/rules/datetime';

/**
 * Conversa do post como o cliente a vê: **só os comentários não internos**
 * (APROVACAO-056, APROVACAO-103), do mais novo para o mais antigo (a ordem
 * efetiva do Laravel, APROVACAO-060), com o autor ("Convidado" sem usuário
 * nem nome, APROVACAO-057) e a data no fuso do cliente. Usada pelo link
 * mágico (e pelo portal no passo D2): o filtro é da consulta, não da tela.
 */
export async function visibleComments(
  db: DbOrTx,
  postId: number,
  timeZone: string,
): Promise<MagicLinkComment[]> {
  const rows = await db
    .select({
      body: comments.body,
      guestName: comments.guestName,
      userName: users.name,
      createdAt: comments.createdAt,
    })
    .from(comments)
    .leftJoin(users, eq(users.id, comments.userId))
    .where(
      and(
        eq(comments.commentableType, MorphType.Post),
        eq(comments.commentableId, postId),
        eq(comments.isInternal, false),
        isNull(comments.deletedAt),
      ),
    )
    .orderBy(desc(comments.createdAt), desc(comments.id));
  return rows.map((row, index) => ({
    key: `c${index}`,
    authorName: row.userName ?? row.guestName ?? 'Convidado',
    body: row.body,
    createdAtLabel: formatDateTimeIn(row.createdAt, timeZone),
  }));
}
