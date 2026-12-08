import 'server-only';
import type { DbOrTx } from '@/server/db/client';
import { MorphType, NotificationType, notifications } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { createLogger } from '@/server/lib/logger';
import { sendMail } from '@/server/mail/send';
import type { MailTemplateInput, MailTemplateName } from '@/server/mail/templates/definitions';
import { type ApprovalStatus, PostType } from '@/shared/enums';
import { POST_ROUTES } from '@/shared/posts-view';
import { captionExcerpt, decisionVerb } from '@/shared/rules/approvals';
import { toLaravelIso8601 } from '@/shared/rules/datetime';
import type { Person } from './records';

/**
 * Notificações do fluxo de aprovação, na forma do Laravel: uma linha em
 * `notifications` por destinatário (canal `database`, gravada **na
 * transação** do caso de uso) e um e-mail pela fila `mail` (canal `mail`),
 * enfileirado **depois do commit** — no Redis não há a atomicidade da fila
 * `database` do Laravel: e-mail de decisão desfeita não sai e o worker não lê
 * dado ainda não gravado (Adaptações para a VPS, itens 1 e 24). A linha em
 * `notifications` nunca leva a URL com o token (APROVACAO-318); as datas dela
 * saem no formato do `toIso8601String()` do Laravel (`toLaravelIso8601`), o
 * mesmo das linhas importadas.
 */

const log = createLogger({ component: 'approvals' });

export interface PendingMail<N extends MailTemplateName = MailTemplateName> {
  template: N;
  to: string;
  data: MailTemplateInput<N>;
}

/** E-mails a enviar quando a transação confirmar. */
export class MailOutbox {
  private readonly items: PendingMail[] = [];

  add<N extends MailTemplateName>(template: N, to: string, data: MailTemplateInput<N>): void {
    this.items.push({ template, to, data } as PendingMail);
  }

  get size(): number {
    return this.items.length;
  }

  /** Destinatários na ordem (para testes e retorno das telas). */
  recipients(): string[] {
    return this.items.map((item) => item.to);
  }

  /**
   * Enfileira tudo (chamar só depois do commit). Redis fora do ar não desfaz
   * o que já foi gravado: a falha vai para o log (sem o conteúdo, que tem o
   * link com o token) e a linha em `notifications` continua lá.
   */
  async flush(): Promise<number> {
    let sent = 0;
    for (const item of this.items.splice(0)) {
      try {
        await sendMail(item.template, item.to, item.data as never);
        sent += 1;
      } catch (error) {
        log.error(
          { err: error, template: item.template },
          'E-mail de aprovação não enfileirado (a ação já foi gravada).',
        );
      }
    }
    return sent;
  }
}

interface PostForMail {
  id: number;
  ulid: string;
  type: PostType;
  caption: string | null;
  scheduledAt: Date | null;
  currentVersion: number;
}

interface ClientForMail {
  name: string;
  timezone: string;
}

async function insertNotification(
  db: DbOrTx,
  type: NotificationType,
  person: Person,
  data: Record<string, unknown>,
): Promise<void> {
  await db.insert(notifications).values({
    type,
    notifiableType: MorphType.User,
    notifiableId: person.id,
    data,
  });
}

function absolute(path: string): string {
  return `${getEnv().APP_URL}${path}`;
}

/** "Aprovação pendente" para um aprovador, com o link pessoal dele (APROVACAO-152 a 155). */
export async function notifyApprovalRequested(
  db: DbOrTx,
  outbox: MailOutbox,
  input: {
    approver: Person;
    post: PostForMail;
    client: ClientForMail;
    dueAt: Date | null;
    url: string;
    linkExpiresAt: Date;
  },
): Promise<void> {
  const { approver, post, client } = input;
  await insertNotification(db, NotificationType.PostAwaitingApproval, approver, {
    tipo: 'aprovacao_pendente',
    post_id: post.id,
    post_ulid: post.ulid,
    cliente: client.name,
    prazo: input.dueAt === null ? null : toLaravelIso8601(input.dueAt),
  });
  outbox.add('approval-requested', approver.email, {
    recipientName: approver.name,
    clientName: client.name,
    postTypeLabel: PostType.label(post.type),
    captionExcerpt: captionExcerpt(post.caption, 180),
    scheduledAt: post.scheduledAt?.toISOString() ?? null,
    dueAt: input.dueAt?.toISOString() ?? null,
    linkExpiresAt: input.linkExpiresAt.toISOString(),
    timezone: client.timezone,
    approvalUrl: input.url,
  });
}

/**
 * "Faltam poucas horas" (APROVACAO-156 a 158). O registro ganha o
 * `post_ulid`, que faltava no Laravel (Adaptações para a VPS, item 12).
 */
export async function notifyDeadlineApproaching(
  db: DbOrTx,
  outbox: MailOutbox,
  input: { approver: Person; post: PostForMail; client: ClientForMail; dueAt: Date; url: string },
): Promise<void> {
  const { approver, post, client } = input;
  await insertNotification(db, NotificationType.ApprovalDeadlineApproaching, approver, {
    tipo: 'prazo_de_aprovacao',
    post_id: post.id,
    post_ulid: post.ulid,
    prazo: toLaravelIso8601(input.dueAt),
  });
  outbox.add('approval-deadline', approver.email, {
    clientName: client.name,
    postLabel: captionExcerpt(post.caption, 180, PostType.label(post.type)),
    dueAt: input.dueAt.toISOString(),
    timezone: client.timezone,
    approvalUrl: input.url,
  });
}

/** Aviso da decisão para a equipe (APROVACAO-159 a 161). */
export async function notifyDecision(
  db: DbOrTx,
  outbox: MailOutbox,
  input: {
    member: Person;
    post: PostForMail;
    client: ClientForMail;
    decision: ApprovalStatus;
    decidedByName: string | null;
    note: string | null;
    postVersion: number;
  },
): Promise<void> {
  const { member, post, client } = input;
  await insertNotification(db, NotificationType.ApprovalDecided, member, {
    tipo: 'aprovacao_decidida',
    post_id: post.id,
    post_ulid: post.ulid,
    decisao: input.decision,
    nota: input.note,
    cliente: client.name,
  });
  outbox.add('approval-decided', member.email, {
    deciderName: input.decidedByName,
    verb: decisionVerb(input.decision),
    clientName: client.name,
    postLabel: captionExcerpt(post.caption, 120, PostType.label(post.type)),
    postVersion: input.postVersion,
    note: input.note,
    postUrl: absolute(POST_ROUTES.show(post.ulid)),
  });
}
