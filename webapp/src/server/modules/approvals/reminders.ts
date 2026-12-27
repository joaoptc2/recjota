import 'server-only';
import { and, asc, between, eq, isNotNull, isNull } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import { approvals, posts } from '@/server/db/schema';
import { createLogger, type Logger } from '@/server/lib/logger';
import { displayTimezone } from '@/server/modules/clients/queries';
import { ApprovalLinkAccess, ApprovalStatus } from '@/shared/enums';
import { APPROVAL_LIMITS, deadlineHoursOf } from '@/shared/rules/approvals';
import { issuePostLink } from './links';
import { MailOutbox, notifyDeadlineApproaching } from './notify';
import { approvalPeopleOf, emailRecipients, isEffectiveDecider } from './people';
import { clientBasics, settingsOfClient } from './records';

const moduleLog = createLogger({ component: 'approvals' });

/**
 * Lembrete de prazo (`approvals:remind`, APROVACAO-061 a APROVACAO-064):
 * job `remind-pending-approvals` do agendador `lembrar-aprovacoes`, de hora
 * em hora (minuto 0, UTC), com a janela de 24 h do payload. Pedidos
 * pendentes, ainda não lembrados, com prazo entre agora e agora + janela
 * (prazo vencido nunca recebe lembrete). Cada aprovador ganha um **link
 * novo** e o e-mail "Faltam poucas horas"; o pedido fica com `reminded_at`.
 *
 * Contexto de sistema explícito (o escopo de tenant não se aplica a jobs,
 * Adaptações para a VPS, item 3). Idempotente e sem impasse: cada pedido é
 * relido numa transação que trava, **na ordem do módulo** (post → link →
 * pedido, a mesma da decisão e da edição; ARQUITETURA, seção 21), o post e
 * depois o pedido (`FOR UPDATE`), e confere tudo de novo — situação,
 * `reminded_at`, prazo na janela e versão. Uma decisão, uma edição ou outra
 * execução que chegou antes já está gravada quando o lembrete relê: o
 * pedido decidido não recebe "Faltam poucas horas", o link nunca sai preso a
 * uma versão que já morreu e cada pedido é lembrado uma vez só. (Antes o
 * pedido era travado primeiro e o post só pela chave estrangeira do link
 * novo: com a decisão travando o post e esperando o pedido, o Postgres
 * abortava uma das duas.) Uma falha num pedido desfaz só ele (é lembrado na
 * próxima hora, se o prazo ainda estiver na janela), vai para o log e não
 * impede os demais. Diferenças do Laravel (ARQUITETURA, seção 21): pedido de
 * post excluído, de cliente arquivado (no Laravel o comando quebrava no
 * meio, APROVACAO-293) ou de uma versão que já não é a atual (o post foi
 * editado enquanto aguardava, e o link novo levaria a "já foi decidido",
 * APROVACAO-192) é pulado sem marcar.
 */
export async function remindPendingApprovals(options: {
  now?: Date;
  hours?: number;
  logger?: Logger;
}): Promise<{ reminded: number; notifications: number }> {
  const now = options.now ?? new Date();
  const hours = options.hours ?? APPROVAL_LIMITS.reminderWindowHours;
  const log = options.logger ?? moduleLog;
  const ctx = systemContext();
  const until = new Date(now.getTime() + hours * 60 * 60 * 1000);
  const candidates = await getDb()
    .select({ id: approvals.id, postId: approvals.postId })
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
  for (const candidate of candidates) {
    const outbox = new MailOutbox();
    let count: number | null;
    try {
      count = await withTransaction((tx) => remindOne(tx, outbox, candidate, { now, until }));
    } catch (error) {
      log.error(
        { error: errorSummary(error), approvalId: candidate.id },
        'Lembrete de prazo não enviado para este pedido (tenta de novo na próxima hora).',
      );
      continue;
    }
    if (count !== null) {
      reminded += 1;
      sent += count;
      await outbox.flush();
    }
  }
  options.logger?.info({ reminded, notifications: sent }, `${sent} lembrete(s) enviado(s).`);
  return { reminded, notifications: sent };
}

/**
 * O erro para o log, sem a consulta: o `DrizzleQueryError` traz no texto os
 * parâmetros da instrução (o e-mail do aprovador, o hash do token do link).
 */
function errorSummary(error: unknown): { name: string; code: string | null; message: string } {
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  const code = (cause as { code?: unknown } | null)?.code;
  return {
    name: error instanceof Error ? error.name : typeof error,
    code: typeof code === 'string' ? code : null,
    message: cause instanceof Error ? cause.message : 'erro desconhecido',
  };
}

/** Um pedido: trava post → pedido, confere de novo e lembra. `null` = pulado sem marcar. */
async function remindOne(
  tx: Transaction,
  outbox: MailOutbox,
  candidate: { id: number; postId: number },
  window: { now: Date; until: Date },
): Promise<number | null> {
  const [post] = await tx
    .select()
    .from(posts)
    .where(eq(posts.id, candidate.postId))
    .limit(1)
    .for('update');
  if (post === undefined || post.deletedAt !== null) {
    return null;
  }
  const [approval] = await tx
    .select()
    .from(approvals)
    .where(eq(approvals.id, candidate.id))
    .limit(1)
    .for('update');
  if (
    approval === undefined ||
    approval.postId !== post.id ||
    approval.status !== ApprovalStatus.Pending ||
    approval.remindedAt !== null ||
    approval.dueAt === null ||
    // O prazo pode ter sido renovado por um reenvio depois da busca (APROVACAO-287).
    approval.dueAt.getTime() < window.now.getTime() ||
    approval.dueAt.getTime() > window.until.getTime() ||
    post.currentVersion !== approval.postVersion
  ) {
    return null;
  }
  const client = await clientBasics(post.clientId, tx);
  if (client.deletedAt !== null) {
    return null;
  }
  const deadlineHours = deadlineHoursOf(await settingsOfClient(post.clientId, tx));
  const timeZone = displayTimezone(client.timezone);
  // Só quem decide e recebe e-mail (com conta, também com o módulo Aprovações) é lembrado
  // (ESPEC-FASE-5, A-D4 e A.6): quem revisa ou acompanha não recebe "Faltam poucas horas".
  // Pessoas travadas FOR SHARE na ordem global (post → users → client_user → approval_guests).
  const { people } = await approvalPeopleOf(post.clientId, tx, { forLinks: true });
  const approvers = emailRecipients(people).filter(isEffectiveDecider);
  for (const approver of approvers) {
    const issued = await issuePostLink(tx, {
      post,
      recipient: { email: approver.email, name: approver.name },
      createdBy: null,
      deadlineHours,
      now: window.now,
      access: ApprovalLinkAccess.Decide,
    });
    await notifyDeadlineApproaching(tx, outbox, {
      approver: { id: approver.userId, name: approver.name, email: approver.email },
      post,
      client: { ulid: client.ulid, name: client.name, timezone: timeZone },
      dueAt: approval.dueAt,
      url: issued.url,
    });
  }
  // Marcado também sem aprovador: cada pedido é lembrado uma vez só (APROVACAO-063).
  await tx.update(approvals).set({ remindedAt: window.now }).where(eq(approvals.id, approval.id));
  return approvers.length;
}
