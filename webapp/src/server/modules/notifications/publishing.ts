import 'server-only';
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { clients, NotificationType, posts, socialAccounts } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { NotFoundError } from '@/server/lib/errors';
import { displayTimezone } from '@/server/modules/clients/queries';
import { AppModule, PostType, PublishStage } from '@/shared/enums';
import { POST_ROUTES } from '@/shared/posts-view';
import { toLaravelIso8601 } from '@/shared/rules/datetime';
import { accountHandle } from '@/shared/rules/posts';
import { publishFailedPush } from '@/shared/rules/push';
import type { MailOutbox } from './outbox';
import { publishingManagers, publishingManagersAndAuthor } from './recipients';
import { insertNotification } from './records';

/**
 * Avisos do motor de publicação, prontos para a Fase C chamar dentro da
 * transação dela (`PostPublished`, `PostPublishFailed`,
 * `PostRescheduledByQuota`; APROVACAO-162 a APROVACAO-170): a linha em
 * `notifications` de cada destinatário é gravada já, no `db` recebido; o
 * e-mail (e o push da falha) vai para a `outbox`, que a Fase C esvazia depois
 * do commit. O post e o cliente são lidos **sem** o filtro de arquivado
 * (cliente arquivado com o aviso na fila derrubava o job no Laravel,
 * APROVACAO-321): o nome do cliente fica fixado nos dados do e-mail. Cliente
 * arquivado cai nos owners/admins, como o `managersForClient`. Devolvem
 * quantas pessoas foram avisadas.
 */

interface LoadedPost {
  id: number;
  ulid: string;
  clientId: number;
  type: PostType;
  caption: string | null;
  createdBy: number | null;
  scheduledAt: Date | null;
  publishedAt: Date | null;
  externalPermalink: string | null;
  publishAttempts: number;
  currentVersion: number;
  clientName: string;
  clientUlid: string;
  clientTimezone: string | null;
  username: string | null;
  displayName: string | null;
  accountId: number | null;
}

async function loadPost(db: DbOrTx, postId: number): Promise<LoadedPost> {
  const [row] = await db
    .select({
      id: posts.id,
      ulid: posts.ulid,
      clientId: posts.clientId,
      type: posts.type,
      caption: posts.caption,
      createdBy: posts.createdBy,
      scheduledAt: posts.scheduledAt,
      publishedAt: posts.publishedAt,
      externalPermalink: posts.externalPermalink,
      publishAttempts: posts.publishAttempts,
      currentVersion: posts.currentVersion,
      clientName: clients.name,
      clientUlid: clients.ulid,
      clientTimezone: clients.timezone,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
      accountId: socialAccounts.id,
    })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .leftJoin(socialAccounts, eq(socialAccounts.id, posts.socialAccountId))
    .where(eq(posts.id, postId))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(`Post ${postId} não encontrado para o aviso.`);
  }
  return row;
}

/** `handle()` da conta, ou `null` sem conta (o registro grava `conta` nulo). */
function handleOf(post: LoadedPost): string | null {
  return post.accountId === null ? null : accountHandle(post);
}

function postUrl(post: LoadedPost): string {
  return `${getEnv().APP_URL}${POST_ROUTES.show(post.ulid)}`;
}

/** O endereço público do Instagram só entra no e-mail se for http(s). */
function safePermalink(value: string | null): string | null {
  return value !== null && /^https?:\/\//i.test(value) ? value : null;
}

/**
 * "Post publicado — {cliente}" (APROVACAO-162 a APROVACAO-164): gestores do
 * cliente (ou owners/admins) e o autor.
 */
export async function notifyPostPublished(
  db: DbOrTx,
  outbox: MailOutbox,
  input: { postId: number },
): Promise<number> {
  const post = await loadPost(db, input.postId);
  const recipients = await publishingManagersAndAuthor(
    db,
    post.clientId,
    post.createdBy,
    AppModule.Conteudo,
  );
  const handle = handleOf(post);
  for (const person of recipients) {
    await insertNotification(db, NotificationType.PostPublished, person.id, {
      tipo: 'post_publicado',
      post_id: post.id,
      post_ulid: post.ulid,
      cliente: post.clientName,
      conta: handle,
      permalink: post.externalPermalink,
      publicado_em: post.publishedAt === null ? null : toLaravelIso8601(post.publishedAt),
    });
    outbox.add(
      'post-published',
      person.email,
      {
        clientName: post.clientName,
        account: handle ?? 'conta',
        scheduledAt: post.scheduledAt?.toISOString() ?? null,
        timezone: displayTimezone(post.clientTimezone),
        permalink: safePermalink(post.externalPermalink),
        postUrl: postUrl(post),
      },
      { clientUlid: post.clientUlid },
    );
  }
  return recipients.length;
}

/**
 * "Post não publicado — {cliente}" (APROVACAO-165 a APROVACAO-167): só na
 * falha **definitiva** (quem decide é o motor da Fase C); gestores (ou
 * owners/admins) e o autor, por e-mail e no aparelho (Web Push: "a equipe
 * recebe falhas", ARQUITETURA §8).
 */
export async function notifyPostPublishFailed(
  db: DbOrTx,
  outbox: MailOutbox,
  input: { postId: number; reason: string; stage: PublishStage },
): Promise<number> {
  const post = await loadPost(db, input.postId);
  const recipients = await publishingManagersAndAuthor(
    db,
    post.clientId,
    post.createdBy,
    AppModule.Conteudo,
  );
  const handle = handleOf(post);
  for (const person of recipients) {
    await insertNotification(db, NotificationType.PostPublishFailed, person.id, {
      tipo: 'post_falhou',
      post_id: post.id,
      post_ulid: post.ulid,
      cliente: post.clientName,
      conta: handle,
      etapa: input.stage,
      motivo: input.reason,
      tentativas: post.publishAttempts,
    });
    outbox.add(
      'post-publish-failed',
      person.email,
      {
        clientName: post.clientName,
        account: handle ?? 'conta',
        scheduledAt: post.scheduledAt?.toISOString() ?? null,
        timezone: displayTimezone(post.clientTimezone),
        stageLabel: PublishStage.label(input.stage),
        reason: input.reason,
        postUrl: postUrl(post),
      },
      { clientUlid: post.clientUlid },
    );
    outbox.push(
      person.id,
      publishFailedPush({
        clientName: post.clientName,
        caption: post.caption,
        typeLabel: PostType.label(post.type),
        postUlid: post.ulid,
        version: post.currentVersion,
      }),
      { clientUlid: post.clientUlid },
    );
  }
  return recipients.length;
}

/**
 * "Post adiado por limite do Instagram — {cliente}" (APROVACAO-168 a
 * APROVACAO-170): só os gestores (ou owners/admins), **sem** o autor. Chamar
 * depois de gravar a nova data (`scheduled_at` lido do post).
 */
export async function notifyPostRescheduledByQuota(
  db: DbOrTx,
  outbox: MailOutbox,
  input: { postId: number; previousScheduledAt: Date; quotaTotal: number },
): Promise<number> {
  const post = await loadPost(db, input.postId);
  const recipients = await publishingManagers(db, post.clientId, AppModule.Conteudo);
  const handle = handleOf(post);
  for (const person of recipients) {
    await insertNotification(db, NotificationType.PostRescheduledByQuota, person.id, {
      tipo: 'post_adiado_por_cota',
      post_id: post.id,
      post_ulid: post.ulid,
      cliente: post.clientName,
      conta: handle,
      agendado_antes: toLaravelIso8601(input.previousScheduledAt),
      agendado_agora: post.scheduledAt === null ? null : toLaravelIso8601(post.scheduledAt),
      limite: input.quotaTotal,
    });
    outbox.add(
      'post-rescheduled-by-quota',
      person.email,
      {
        clientName: post.clientName,
        account: handle ?? 'conta',
        previousAt: input.previousScheduledAt.toISOString(),
        newAt: post.scheduledAt?.toISOString() ?? null,
        timezone: displayTimezone(post.clientTimezone),
        limit: input.quotaTotal,
        postUrl: postUrl(post),
      },
      { clientUlid: post.clientUlid },
    );
  }
  return recipients.length;
}
