import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { approvalLinks, clientUser, invitations } from '@/server/db/schema';
import { decryptSecret, sha256Hex } from '@/server/lib/crypto';
import { ApprovalStatus, ConnectionStatus, PostStatus, RoleName, UserType } from '@/shared/enums';
import { resetDb } from '../../helpers/db';
import {
  attachMediaToPost,
  createApproval,
  createApprovalLink,
  createCampaign,
  createClient,
  createCloudConnection,
  createComment,
  createInvitation,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createTask,
  createUser,
  type PostState,
} from '../../helpers/factories';

describe('factories de teste', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('cliente com configurações', async () => {
    const plain = await createClient();
    expect(plain.settings).toBeNull();
    const configured = await createClient({ settings: { approvalDeadlineHours: 24 } });
    expect(configured.settings).toMatchObject({
      clientId: configured.id,
      approvalRequired: true,
      approvalDeadlineHours: 24,
      minApprovals: 1,
    });
  });

  it('usuário com papel, tipo coerente e vínculo ao cliente', async () => {
    const client = await createClient();
    const approver = await createUser({
      role: RoleName.ClientAdmin,
      clients: [{ client, isPrimaryContact: true }],
    });
    expect(approver.type).toBe(UserType.Client);
    expect(approver.isActive).toBe(true);
    expect(approver.emailVerifiedAt).toBeInstanceOf(Date);
    expect(approver.password.startsWith('$argon2id$')).toBe(true);

    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    expect(gestor.type).toBe(UserType.Agency);

    const links = await getDb().select().from(clientUser).where(eq(clientUser.clientId, client.id));
    expect(links.map((link) => [link.userId, link.role, link.isPrimaryContact])).toEqual([
      [approver.id, RoleName.ClientAdmin, true],
      [gestor.id, RoleName.Gestor, false],
    ]);

    const semPapel = await createUser();
    expect(semPapel.role).toBeNull();
    await expect(createUser({ clients: [client] })).rejects.toThrow(/sem papel/);
  });

  it('conta social com token cifrado e estados', async () => {
    const account = await createSocialAccount();
    expect(account.accessToken).not.toBe(account.plainAccessToken);
    expect(decryptSecret(account.accessToken ?? '')).toBe(account.plainAccessToken);
    const expired = await createSocialAccount({ clientId: account.clientId, state: 'expired' });
    expect(expired.connectionStatus).toBe(ConnectionStatus.Expired);
    expect(expired.tokenExpiresAt?.getTime()).toBeLessThan(Date.now());

    const cloud = await createCloudConnection({ clientId: account.clientId, state: 'onedrive' });
    expect(cloud.provider).toBe('onedrive');
    expect(decryptSecret(cloud.accessToken ?? '')).toMatch(/^EwB\./);
  });

  it.each<[PostState, PostStatus, ApprovalStatus]>([
    ['draft', PostStatus.Draft, ApprovalStatus.Pending],
    ['inReview', PostStatus.InReview, ApprovalStatus.Pending],
    ['awaitingClient', PostStatus.AwaitingClient, ApprovalStatus.Pending],
    ['approved', PostStatus.Approved, ApprovalStatus.Approved],
    ['scheduled', PostStatus.Scheduled, ApprovalStatus.Approved],
    ['published', PostStatus.Published, ApprovalStatus.Approved],
    ['failed', PostStatus.Failed, ApprovalStatus.Pending],
  ])('post no estado %s', async (state, status, approvalStatus) => {
    const post = await createPost({ state });
    expect(post.status).toBe(status);
    expect(post.approvalStatus).toBe(approvalStatus);
    expect(post.currentVersion).toBe(1);
    expect(post.scheduledAt?.getTime()).toBeGreaterThan(Date.now());
    if (state === 'published') {
      expect(post.publishedAt?.getTime()).toBeLessThan(Date.now());
    }
    if (state === 'failed') {
      expect(post.lastErrorIsPermanent).toBe(true);
    }
  });

  it('mídia, campanha, tarefa e comentário pertencem ao cliente do post', async () => {
    const client = await createClient();
    const campaign = await createCampaign({ clientId: client.id });
    const post = await createPost({
      clientId: client.id,
      campaignId: campaign.id,
      type: 'carousel',
    });
    const image = await createMediaAsset({ clientId: client.id });
    const video = await createMediaAsset({ clientId: client.id, kind: 'video', videoSeconds: 12 });
    expect(image.mimeType).toBe('image/jpeg');
    expect(video.durationMs).toBe(12_000);

    const firstItem = await attachMediaToPost(post, image);
    const secondItem = await attachMediaToPost(post, video);
    expect([firstItem.position, secondItem.position]).toEqual([0, 1]);

    const comment = await createComment({ post, internal: true });
    expect(comment).toMatchObject({
      clientId: client.id,
      commentableType: 'post',
      commentableId: post.id,
      isInternal: true,
    });
    const task = await createTask({ clientId: client.id, relatedPostId: post.id });
    expect(task.clientId).toBe(client.id);
  });

  it('aprovação e link mágico presos à versão do post, só o hash do token no banco', async () => {
    const post = await createPost({ state: 'awaitingClient', currentVersion: 3 });
    const approval = await createApproval({ post });
    expect(approval).toMatchObject({
      clientId: post.clientId,
      postId: post.id,
      postVersion: 3,
      status: ApprovalStatus.Pending,
    });
    expect(approval.dueAt?.getTime()).toBeGreaterThan(Date.now());

    const { link, token } = await createApprovalLink({ post });
    expect(token).toMatch(/^[A-Za-z0-9]{64}$/);
    expect(link.token).toBe(sha256Hex(token));
    expect(link.boundVersion).toBe(3);
    expect(link.expiresAt.getTime()).toBeGreaterThan(Date.now());
    const stored = await getDb().select().from(approvalLinks).where(eq(approvalLinks.token, token));
    expect(stored).toHaveLength(0);

    const batch = await createApprovalLink({ post: null, clientId: post.clientId });
    expect(batch.link.postId).toBeNull();
    expect(batch.link.scope).toBe('batch');
  });

  it('convite com token em hash e estados', async () => {
    const { invitation, token } = await createInvitation();
    expect(invitation.token).toBe(sha256Hex(token));
    expect(invitation.role).toBe(RoleName.Criador);
    const expired = await createInvitation({ state: 'expired' });
    expect(expired.invitation.expiresAt.getTime()).toBeLessThan(Date.now());
    const rows = await getDb().select().from(invitations);
    expect(rows).toHaveLength(2);
  });

  it('as relações do Drizzle resolvem em todas as tabelas (db.query com todos os "with")', async () => {
    const client = await createClient({ settings: true });
    const user = await createUser({ role: RoleName.Gestor, clients: [client] });
    const post = await createPost({ clientId: client.id, createdBy: user.id, state: 'approved' });
    await attachMediaToPost(post, await createMediaAsset({ clientId: client.id }));
    await createApproval({ post, requestedBy: user.id });
    await createTask({ clientId: client.id, assigneeId: user.id });

    const db = getDb();
    const relational = (db._.schema ?? {}) as Record<
      string,
      { relations: Record<string, unknown> }
    >;
    const query = db.query as unknown as Record<
      string,
      { findMany(config: { with: Record<string, true>; limit: number }): Promise<unknown[]> }
    >;
    for (const [table, config] of Object.entries(relational)) {
      const withAll = Object.fromEntries(
        Object.keys(config.relations).map((name) => [name, true as const]),
      );
      await expect(
        query[table]?.findMany({ with: withAll, limit: 1 }),
        table,
      ).resolves.toBeDefined();
    }

    const loaded = await db.query.posts.findFirst({
      where: (table, { eq: equals }) => equals(table.id, post.id),
      with: {
        client: { with: { settings: true } },
        author: true,
        postMedia: { with: { mediaAsset: true } },
        approvals: true,
      },
    });
    expect(loaded?.client.settings?.clientId).toBe(client.id);
    expect(loaded?.author?.id).toBe(user.id);
    expect(loaded?.postMedia).toHaveLength(1);
    expect(loaded?.approvals).toHaveLength(1);

    const withTasks = await db.query.users.findFirst({
      where: (table, { eq: equals }) => equals(table.id, user.id),
      with: { assignedTasks: true, clientLinks: true },
    });
    expect(withTasks?.assignedTasks).toHaveLength(1);
    expect(withTasks?.clientLinks).toHaveLength(1);
  });
});
