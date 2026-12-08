import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import {
  approvalLinks,
  approvals,
  comments,
  MorphType,
  mediaAssets,
  notifications,
  postMedia,
  posts,
} from '@/server/db/schema';
import { RoleName } from '@/shared/enums';
import { contextFor } from './auth';
import {
  attachMediaToPost,
  type ClientAttrs,
  createClient,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createUser,
  daysFromNow,
  type PostAttrs,
  type PostRow,
} from './factories';

/**
 * Cenário dos testes de aprovação: um cliente com gestor, criador, aprovador
 * (`client_admin`) e visualizador (`client_viewer`), conta conectada e um
 * post pronto para enviar (mídia, conta, legenda e data futura: a lista de
 * bloqueios vazia).
 */
export async function approvalScenario(options: { client?: ClientAttrs; approvers?: number } = {}) {
  const client = await createClient({
    name: 'Acme Café',
    timezone: 'America/Sao_Paulo',
    ...options.client,
  });
  const gestor = await createUser({
    name: 'Gabriel Gestor',
    role: RoleName.Gestor,
    clients: [client],
  });
  const criador = await createUser({
    name: 'Carla Criadora',
    role: RoleName.Criador,
    clients: [client],
  });
  const approverList = [];
  for (let i = 0; i < (options.approvers ?? 1); i++) {
    approverList.push(
      await createUser({
        name: i === 0 ? 'Marcos da Acme' : `Aprovador ${i + 1}`,
        email:
          i === 0 ? `marcos-${client.id}@acme.test` : `aprovador${i + 1}-${client.id}@acme.test`,
        role: RoleName.ClientAdmin,
        clients: [client],
      }),
    );
  }
  const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
  const account = await createSocialAccount({ clientId: client.id, username: 'acmecafe' });
  return {
    client,
    gestor,
    criador,
    approver: approverList[0],
    approvers: approverList,
    viewer,
    account,
    ctx: {
      gestor: await contextFor(gestor),
      criador: await contextFor(criador),
      viewer: await contextFor(viewer),
      approver: approverList[0] ? await contextFor(approverList[0]) : null,
    },
  };
}

/** Post pronto para aprovação (sem bloqueios), com uma imagem e a conta do cliente. */
export async function readyPost(
  clientId: number,
  accountId: number,
  attrs: PostAttrs = {},
): Promise<PostRow> {
  const post = await createPost({
    clientId,
    socialAccountId: accountId,
    caption: 'Peça para aprovação #cafe',
    scheduledAt: daysFromNow(10),
    ...attrs,
  });
  const asset = await createMediaAsset({ clientId });
  await attachMediaToPost(post, asset);
  return post;
}

export async function reloadPost(post: Pick<PostRow, 'id'>): Promise<PostRow> {
  const [row] = await getDb().select().from(posts).where(eq(posts.id, post.id));
  if (row === undefined) {
    throw new Error('post sumiu');
  }
  return row;
}

export async function approvalsOf(post: Pick<PostRow, 'id'>) {
  return getDb()
    .select()
    .from(approvals)
    .where(eq(approvals.postId, post.id))
    .orderBy(asc(approvals.id));
}

export async function linksOf(post: Pick<PostRow, 'id'>) {
  return getDb()
    .select()
    .from(approvalLinks)
    .where(eq(approvalLinks.postId, post.id))
    .orderBy(asc(approvalLinks.id));
}

export async function commentsOf(post: Pick<PostRow, 'id'>) {
  return getDb()
    .select()
    .from(comments)
    .where(and(eq(comments.commentableType, MorphType.Post), eq(comments.commentableId, post.id)))
    .orderBy(asc(comments.id));
}

export async function notificationsOf(userId: number) {
  return getDb()
    .select()
    .from(notifications)
    .where(
      and(eq(notifications.notifiableType, MorphType.User), eq(notifications.notifiableId, userId)),
    )
    .orderBy(asc(notifications.createdAt));
}

/** Token em claro do link a partir da URL emitida (`.../aprovar/<token>`). */
export function tokenOf(url: string): string {
  const token = new URL(url).pathname.split('/').at(-1);
  if (token === undefined || token === '') {
    throw new Error(`URL sem token: ${url}`);
  }
  return token;
}

/** ULIDs das mídias do post, na ordem (o que o composer manda no formulário). */
export async function mediaUlidsOf(post: Pick<PostRow, 'id'>): Promise<string[]> {
  const rows = await getDb()
    .select({ ulid: mediaAssets.ulid })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(eq(postMedia.postId, post.id))
    .orderBy(asc(postMedia.position));
  return rows.map((row) => row.ulid);
}
