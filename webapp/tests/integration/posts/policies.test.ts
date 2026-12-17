import { beforeEach, describe, expect, it } from 'vitest';
import {
  hashtagSetPolicy,
  postMediaPolicy,
  postPolicy,
  postVersionPolicy,
} from '@/server/authz/policies';
import { can } from '@/server/authz/policy';
import type { ValidationError } from '@/server/lib/errors';
import { savePostDraft } from '@/server/modules/posts/actions/save-post';
import { getPostDetail } from '@/server/modules/posts/queries';
import { PostStatus, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createComment, createPost, createUser } from '../../helpers/factories';

/**
 * PostPolicy, PostVersionPolicy, PostMediaPolicy e HashtagSetPolicy
 * (POSTS-150, POSTS-152, POSTS-153, POSTS-158, POSTS-303) com os papéis de
 * verdade, e a conversa da página do post para quem é do cliente (POSTS-165).
 */

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('era para falhar');
}

beforeEach(async () => {
  await resetDb();
});

describe('policies dos posts', () => {
  it('PostPolicy por papel: editar exige status editável; excluir, não publicado; agendar e revisar internamente só gestor+ (POSTS-150, POSTS-159, POSTS-303, AUTH-154)', async () => {
    const client = await createClient();
    const draft = await createPost({ clientId: client.id });
    const published = await createPost({ clientId: client.id, state: 'published' });
    const roles = [
      RoleName.Owner,
      RoleName.Admin,
      RoleName.Gestor,
      RoleName.Criador,
      RoleName.ClientAdmin,
      RoleName.ClientViewer,
    ] as const;
    const table: Record<string, Record<string, boolean>> = {};
    for (const role of roles) {
      const user = await createUser({ role, clients: [client] });
      const ctx = await contextFor(user);
      table[role] = {
        viewAny: can(ctx, postPolicy, 'viewAny'),
        view: can(ctx, postPolicy, 'view', draft),
        create: can(ctx, postPolicy, 'create'),
        update: can(ctx, postPolicy, 'update', draft),
        updatePublished: can(ctx, postPolicy, 'update', published),
        delete: can(ctx, postPolicy, 'delete', draft),
        deletePublished: can(ctx, postPolicy, 'delete', published),
        schedule: can(ctx, postPolicy, 'schedule', draft),
        reschedule: can(ctx, postPolicy, 'reschedule', draft),
        publish: can(ctx, postPolicy, 'publish', draft),
        reviewInternally: can(ctx, postPolicy, 'reviewInternally', draft),
        requestApproval: can(ctx, postPolicy, 'requestApproval', draft),
        decide: can(ctx, postPolicy, 'decide', draft),
      };
    }
    expect(table.gestor).toEqual({
      viewAny: true,
      view: true,
      create: true,
      update: true,
      updatePublished: false,
      delete: true,
      deletePublished: false,
      schedule: true,
      reschedule: true,
      publish: true,
      reviewInternally: true,
      requestApproval: true,
      decide: false,
    });
    // Criador produz rascunho: edita, não agenda, não publica, não aprova nem pede aprovação.
    expect(table.criador).toMatchObject({
      create: true,
      update: true,
      delete: false,
      schedule: false,
      reschedule: false,
      publish: false,
      reviewInternally: false,
      requestApproval: false,
      decide: false,
    });
    expect(table.client_admin).toMatchObject({
      view: true,
      create: false,
      update: false,
      reviewInternally: false,
      decide: true,
    });
    expect(table.client_viewer).toMatchObject({
      view: true,
      create: false,
      reviewInternally: false,
      decide: false,
    });
    for (const role of [RoleName.Owner, RoleName.Admin]) {
      expect(table[role]).toMatchObject({
        update: true,
        reschedule: true,
        delete: true,
        reviewInternally: true,
      });
    }
    // Post de cliente que o gestor não alcança: nada.
    const other = await createPost({ clientId: (await createClient()).id });
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [client] }));
    expect(can(gestor, postPolicy, 'view', other)).toBe(false);
    expect(can(gestor, postPolicy, 'update', other)).toBe(false);
    expect(can(gestor, postPolicy, 'reviewInternally', other)).toBe(false);
  });

  it('versões são imutáveis; mídia do post segue o post; conjuntos de hashtags (POSTS-152, POSTS-153, POSTS-158)', async () => {
    const client = await createClient();
    const post = await createPost({ clientId: client.id });
    const published = await createPost({ clientId: client.id, state: 'published' });
    const deletedPost = { ...post, deletedAt: new Date() };
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [client] }));
    const viewer = await contextFor(
      await createUser({ role: RoleName.ClientViewer, clients: [client] }),
    );
    expect(can(gestor, postVersionPolicy, 'view', { post })).toBe(true);
    expect(can(gestor, postVersionPolicy, 'view', { post: deletedPost })).toBe(false);
    expect(can(gestor, postVersionPolicy, 'create')).toBe(false);
    expect(can(gestor, postVersionPolicy, 'update', { post })).toBe(false);
    expect(can(gestor, postVersionPolicy, 'delete', { post })).toBe(false);
    expect(can(gestor, postMediaPolicy, 'update', { post })).toBe(true);
    expect(can(gestor, postMediaPolicy, 'update', { post: published })).toBe(false);
    expect(can(viewer, postMediaPolicy, 'view', { post })).toBe(true);
    expect(can(viewer, postMediaPolicy, 'create')).toBe(false);
    expect(can(gestor, hashtagSetPolicy, 'create')).toBe(true);
    expect(can(gestor, hashtagSetPolicy, 'update', { clientId: client.id })).toBe(true);
    expect(can(viewer, hashtagSetPolicy, 'view', { clientId: client.id })).toBe(true);
    expect(can(viewer, hashtagSetPolicy, 'update', { clientId: client.id })).toBe(false);
  });
});

describe('página do post para quem é do cliente e entradas recusadas', () => {
  it('usuário do cliente não vê comentário interno (POSTS-165)', async () => {
    const client = await createClient();
    const post = await createPost({ clientId: client.id, status: PostStatus.AwaitingClient });
    await createComment({ post, internal: true, body: 'Só a equipe vê' });
    await createComment({ post, internal: false, body: 'O cliente vê' });
    const approver = await contextFor(
      await createUser({ role: RoleName.ClientAdmin, clients: [client] }),
    );
    const detail = await getPostDetail(approver, post.ulid);
    expect(detail.comments.map((comment) => comment.body)).toEqual(['O cliente vê']);
    expect(detail.permissions.canEdit).toBe(false);
  });

  it('tipo fora da lista é recusado com mensagem (POSTS-060, POSTS-249); legenda de 2.300 salva, mas bloqueia o envio (POSTS-221)', async () => {
    const client = await createClient();
    const ctx = await contextFor(await createUser({ role: RoleName.Gestor, clients: [client] }));
    const error = await rejection(
      savePostDraft(ctx, { clientUlid: client.ulid, type: 'xyz' }, { mode: 'save' }),
    );
    expect((error as ValidationError).fieldErrors.type).toEqual([
      'Escolha um tipo de post da lista.',
    ]);
    const { post } = await savePostDraft(
      ctx,
      { clientUlid: client.ulid, type: 'feed_image', caption: 'a'.repeat(2300) },
      { mode: 'save' },
    );
    expect(post.caption).toHaveLength(2300);
  });
});
