import 'server-only';
import type { DbOrTx } from '@/server/db/client';
import { MorphType, type NotificationType, notifications } from '@/server/db/schema';

/**
 * Uma linha em `notifications` por destinatário (canal `database` do
 * Laravel), na forma do Laravel (`notifiable_type = user`, `data` em JSON),
 * gravada **na transação** de quem avisa. Nenhuma tela lê estas linhas, como
 * no Laravel (TELAS-201, APROVACAO-213): elas ficam para o histórico e para a
 * importação; o aviso imediato é o e-mail e, no PWA, o Web Push.
 */
export async function insertNotification(
  db: DbOrTx,
  type: NotificationType,
  userId: number,
  data: Record<string, unknown>,
  options: { createdAt?: Date } = {},
): Promise<void> {
  await db.insert(notifications).values({
    type,
    notifiableType: MorphType.User,
    notifiableId: userId,
    data,
    ...(options.createdAt === undefined
      ? {}
      : { createdAt: options.createdAt, updatedAt: options.createdAt }),
  });
}
