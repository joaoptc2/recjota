import 'server-only';
import { and, asc, between, eq, isNotNull, isNull } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import { approvals, posts } from '@/server/db/schema';
import type { Logger } from '@/server/lib/logger';
import { displayTimezone } from '@/server/modules/clients/queries';
import { ApprovalStatus } from '@/shared/enums';
import { APPROVAL_LIMITS, deadlineHoursOf } from '@/shared/rules/approvals';
import { issuePostLink } from './links';
import { MailOutbox, notifyDeadlineApproaching } from './notify';
import { approversOf, clientBasics, settingsOfClient } from './records';

/**
 * Lembrete de prazo (`approvals:remind`, APROVACAO-061 a APROVACAO-064):
 * job `remind-pending-approvals` do agendador `lembrar-aprovacoes`, de hora
 * em hora (minuto 0, UTC), com a janela de 24 h do payload. Pedidos
 * pendentes, ainda não lembrados, com prazo entre agora e agora + janela
 * (prazo vencido nunca recebe lembrete). Cada aprovador ganha um **link
 * novo** e o e-mail "Faltam poucas horas"; o pedido fica com `reminded_at`.
 *
 * Contexto de sistema explícito (o escopo de tenant não se aplica a jobs,
 * Adaptações para a VPS, item 3). Idempotente: o pedido é travado
 * (`FOR UPDATE`) e conferido de novo (`reminded_at` nulo) na mesma transação
 * que emite os links, grava as linhas em `notifications` e marca
 * `reminded_at`; uma execução simultânea espera a trava, relê o pedido já
 * marcado e pula — cada pedido é lembrado uma vez só. Uma falha no meio
 * desfaz tudo (o pedido é lembrado na próxima hora). Diferenças do Laravel (ARQUITETURA, seção 21): pedido de post
 * excluído, de cliente arquivado (no Laravel o comando quebrava no meio,
 * APROVACAO-293) ou de uma versão que já não é a atual (o post foi editado
 * enquanto aguardava, e o link novo levaria a "já foi decidido",
 * APROVACAO-192) é pulado sem marcar.
 */
export async function remindPendingApprovals(options: {
  now?: Date;
  hours?: number;
  logger?: Logger;
}): Promise<{ reminded: number; notifications: number }> {
  const now = options.now ?? new Date();
  const hours = options.hours ?? APPROVAL_LIMITS.reminderWindowHours;
  const ctx = systemContext();
  const until = new Date(now.getTime() + hours * 60 * 60 * 1000);
  const candidates = await getDb()
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        tenantScope(ctx, approvals.clientId),
        eq(approvals.status, ApprovalStatus.Pending),
        isNull(approvals.remindedAt),
        isNotNull(approvals.dueAt),
        between(approvals.dueAt, now, until),
      ),
    )
    .orderBy(asc(approvals.dueAt), asc(approvals.id));

  let reminded = 0;
  let sent = 0;
  for (const { id } of candidates) {
    const outbox = new MailOutbox();
    const count = await withTransaction(async (tx) => {
      const [approval] = await tx
        .select()
        .from(approvals)
        .where(eq(approvals.id, id))
        .limit(1)
        .for('update');
      if (
        approval === undefined ||
        approval.status !== ApprovalStatus.Pending ||
        approval.remindedAt !== null ||
        approval.dueAt === null
      ) {
        return null;
      }
      const [post] = await tx
        .select()
        .from(posts)
        .where(and(eq(posts.id, approval.postId), isNull(posts.deletedAt)))
        .limit(1);
      if (post === undefined || post.currentVersion !== approval.postVersion) {
        return null;
      }
      const client = await clientBasics(post.clientId, tx);
      if (client.deletedAt !== null) {
        return null;
      }
      const deadlineHours = deadlineHoursOf(await settingsOfClient(post.clientId, tx));
      const timeZone = displayTimezone(client.timezone);
      const approvers = await approversOf(post.clientId, tx);
      for (const approver of approvers) {
        const issued = await issuePostLink(tx, {
          post,
          recipient: approver,
          createdBy: null,
          deadlineHours,
          now,
        });
        await notifyDeadlineApproaching(tx, outbox, {
          approver,
          post,
          client: { name: client.name, timezone: timeZone },
          dueAt: approval.dueAt,
          url: issued.url,
        });
      }
      // Marcado também sem aprovador: cada pedido é lembrado uma vez só (APROVACAO-063).
      await tx.update(approvals).set({ remindedAt: now }).where(eq(approvals.id, approval.id));
      return approvers.length;
    });
    if (count !== null) {
      reminded += 1;
      sent += count;
      await outbox.flush();
    }
  }
  options.logger?.info({ reminded, notifications: sent }, `${sent} lembrete(s) enviado(s).`);
  return { reminded, notifications: sent };
}
