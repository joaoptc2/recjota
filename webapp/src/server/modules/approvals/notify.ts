import 'server-only';
import type { DbOrTx } from '@/server/db/client';
import { NotificationType } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import type { MailOutbox } from '@/server/modules/notifications/outbox';
import { insertNotification as insertRow } from '@/server/modules/notifications/records';
import { type ApprovalStatus, PostType } from '@/shared/enums';
import { POST_ROUTES } from '@/shared/posts-view';
import { captionExcerpt, decisionVerb } from '@/shared/rules/approvals';
import { toLaravelIso8601 } from '@/shared/rules/datetime';
import { approvalRequestedPush, decisionPush } from '@/shared/rules/push';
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

export {
  type FlushResult,
  MailOutbox,
  type PendingMail,
} from '@/server/modules/notifications/outbox';

interface PostForMail {
  id: number;
  ulid: string;
  type: PostType;
  caption: string | null;
  scheduledAt: Date | null;
  currentVersion: number;
}

interface ClientForMail {
  /** ULID do cliente: o marcador do e-mail na fila (exclusão LGPD, ARQUITETURA §30). */
  ulid: string;
  name: string;
  timezone: string;
}

function insertNotification(
  db: DbOrTx,
  type: NotificationType,
  person: Person,
  data: Record<string, unknown>,
): Promise<void> {
  return insertRow(db, type, person.id, data);
}

function absolute(path: string): string {
  return `${getEnv().APP_URL}${path}`;
}

/** Destinatário de um aviso de aprovação: com conta (`id`) ou sem conta (`id` nulo, só e-mail). */
export interface ApprovalRecipient {
  id: number | null;
  name: string;
  email: string;
}

/**
 * "Aprovação pendente" para quem decide, com o link pessoal dele (APROVACAO-152 a 155), e o aviso
 * no aparelho (Web Push, seção 23 da ARQUITETURA): leva ao cartão do post na fila do portal,
 * nunca ao link com o token. Pessoa da aprovação sem conta (ESPEC-FASE-5, A-D7) recebe só o
 * e-mail: não tem linha em `notifications` nem aparelho.
 */
export async function notifyApprovalRequested(
  db: DbOrTx,
  outbox: MailOutbox,
  input: {
    approver: ApprovalRecipient;
    post: PostForMail;
    client: ClientForMail;
    dueAt: Date | null;
    url: string;
    linkExpiresAt: Date;
  },
): Promise<void> {
  const { approver, post, client } = input;
  if (approver.id !== null) {
    await insertRow(db, NotificationType.PostAwaitingApproval, approver.id, {
      tipo: 'aprovacao_pendente',
      post_id: post.id,
      post_ulid: post.ulid,
      cliente: client.name,
      prazo: input.dueAt === null ? null : toLaravelIso8601(input.dueAt),
    });
  }
  outbox.add(
    'approval-requested',
    approver.email,
    {
      recipientName: approver.name,
      clientName: client.name,
      postTypeLabel: PostType.label(post.type),
      captionExcerpt: captionExcerpt(post.caption, 180),
      scheduledAt: post.scheduledAt?.toISOString() ?? null,
      dueAt: input.dueAt?.toISOString() ?? null,
      linkExpiresAt: input.linkExpiresAt.toISOString(),
      timezone: client.timezone,
      approvalUrl: input.url,
    },
    { clientUlid: client.ulid },
  );
  if (approver.id !== null) {
    outbox.push(
      approver.id,
      approvalRequestedPush({
        clientName: client.name,
        caption: post.caption,
        typeLabel: PostType.label(post.type),
        postUlid: post.ulid,
        version: post.currentVersion,
      }),
      { clientUlid: client.ulid },
    );
  }
}

/**
 * E-mail de quem revisa ("revise", ESPEC-FASE-5 A-D4): o link "comentar" do post, sem decidir.
 * Só e-mail: quem revisa não recebe push nem a linha "Aprovação pendente" (A-D4).
 */
export function notifyReviewRequested(
  outbox: MailOutbox,
  input: {
    recipient: ApprovalRecipient;
    post: PostForMail;
    client: ClientForMail;
    dueAt: Date | null;
    url: string;
    linkExpiresAt: Date;
  },
): void {
  const { recipient, post, client } = input;
  outbox.add(
    'approval-review-requested',
    recipient.email,
    {
      recipientName: recipient.name,
      clientName: client.name,
      postTypeLabel: PostType.label(post.type),
      captionExcerpt: captionExcerpt(post.caption, 180),
      scheduledAt: post.scheduledAt?.toISOString() ?? null,
      dueAt: input.dueAt?.toISOString() ?? null,
      linkExpiresAt: input.linkExpiresAt.toISOString(),
      timezone: client.timezone,
      linkUrl: input.url,
    },
    { clientUlid: client.ulid },
  );
}

/**
 * E-mail de quem acompanha ("acompanhe", A-D4): o link "só ver", a cada envio. Só e-mail.
 */
export function notifyFollowUp(
  outbox: MailOutbox,
  input: {
    recipient: ApprovalRecipient;
    post: PostForMail;
    client: ClientForMail;
    url: string;
    linkExpiresAt: Date;
  },
): void {
  const { recipient, post, client } = input;
  outbox.add(
    'approval-follow-up',
    recipient.email,
    {
      recipientName: recipient.name,
      clientName: client.name,
      postTypeLabel: PostType.label(post.type),
      captionExcerpt: captionExcerpt(post.caption, 180),
      scheduledAt: post.scheduledAt?.toISOString() ?? null,
      linkExpiresAt: input.linkExpiresAt.toISOString(),
      timezone: client.timezone,
      linkUrl: input.url,
    },
    { clientUlid: client.ulid },
  );
}

/**
 * "Faltam poucas horas" (APROVACAO-156 a 158). O registro ganha o
 * `post_ulid`, que faltava no Laravel (Adaptações para a VPS, item 12).
 */
export async function notifyDeadlineApproaching(
  db: DbOrTx,
  outbox: MailOutbox,
  input: {
    approver: ApprovalRecipient;
    post: PostForMail;
    client: ClientForMail;
    dueAt: Date;
    url: string;
  },
): Promise<void> {
  const { approver, post, client } = input;
  if (approver.id !== null) {
    await insertRow(db, NotificationType.ApprovalDeadlineApproaching, approver.id, {
      tipo: 'prazo_de_aprovacao',
      post_id: post.id,
      post_ulid: post.ulid,
      prazo: toLaravelIso8601(input.dueAt),
    });
  }
  outbox.add(
    'approval-deadline',
    approver.email,
    {
      clientName: client.name,
      postLabel: captionExcerpt(post.caption, 180, PostType.label(post.type)),
      dueAt: input.dueAt.toISOString(),
      timezone: client.timezone,
      approvalUrl: input.url,
    },
    { clientUlid: client.ulid },
  );
}

/** Aviso da decisão para a equipe (APROVACAO-159 a 161), por e-mail e no aparelho. */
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
    /** Revisão de vídeo (trilha V, V-D7): rodada acima do combinado; só avisa, nunca bloqueia. */
    roundNote?: string | null;
  },
): Promise<void> {
  const { member, post, client } = input;
  const roundNote = input.roundNote ?? null;
  await insertNotification(db, NotificationType.ApprovalDecided, member, {
    tipo: 'aprovacao_decidida',
    post_id: post.id,
    post_ulid: post.ulid,
    decisao: input.decision,
    nota: input.note,
    cliente: client.name,
    ...(roundNote === null ? {} : { rodada: roundNote }),
  });
  outbox.add(
    'approval-decided',
    member.email,
    {
      deciderName: input.decidedByName,
      verb: decisionVerb(input.decision),
      clientName: client.name,
      postLabel: captionExcerpt(post.caption, 120, PostType.label(post.type)),
      postVersion: input.postVersion,
      note: input.note,
      postUrl: absolute(POST_ROUTES.show(post.ulid)),
      ...(roundNote === null ? {} : { roundNote }),
    },
    { clientUlid: client.ulid },
  );
  outbox.push(
    member.id,
    decisionPush({
      deciderName: input.decidedByName,
      verb: decisionVerb(input.decision),
      clientName: client.name,
      caption: post.caption,
      typeLabel: PostType.label(post.type),
      postUlid: post.ulid,
      version: input.postVersion,
    }),
    { clientUlid: client.ulid },
  );
}
