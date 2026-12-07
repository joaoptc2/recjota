import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  approvalLinks,
  MorphType,
  postMedia,
  posts,
  postVersions,
} from '@/server/db/schema';
import { formatDateTime } from '@/server/lib/dates';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { savePostDraft } from '@/server/modules/posts/actions/save-post';
import { createPostRecord, syncPostMedia } from '@/server/modules/posts/persistence';
import { ApprovalStatus, PostStatus, PostType, RoleName } from '@/shared/enums';
import { toLocalInputIn } from '@/shared/rules/datetime';
import type { PostComposerInput } from '@/shared/schemas/posts';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import {
  attachMediaToPost,
  type ClientRow,
  createApprovalLink,
  createCampaign,
  createClient,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createUser,
  type MediaAssetRow,
  type PostRow,
  type UserRow,
} from '../../helpers/factories';

/**
 * Criar, editar, mídia, versões e posts irmãos contra o Postgres real — o
 * `PostLifecycleTest` e o `ComposerAcceptanceTest` do Laravel, mais as
 * correções registradas na ARQUITETURA (seção 18).
 */

async function setup(role: RoleName = RoleName.Gestor) {
  const client = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
  const user = await createUser({ role, clients: [client] });
  const account = await createSocialAccount({ clientId: client.id, username: 'acme' });
  return { client, user, account, ctx: await contextFor(user) };
}

async function images(client: ClientRow, count: number): Promise<MediaAssetRow[]> {
  const list: MediaAssetRow[] = [];
  for (let i = 0; i < count; i++) {
    list.push(await createMediaAsset({ clientId: client.id }));
  }
  return list;
}

function form(overrides: Partial<PostComposerInput> = {}): PostComposerInput {
  return { type: PostType.FeedImage, caption: 'Legenda', ...overrides };
}

async function mediaOf(post: Pick<PostRow, 'id'>) {
  return getDb()
    .select()
    .from(postMedia)
    .where(eq(postMedia.postId, post.id))
    .orderBy(asc(postMedia.position));
}

async function versionsOf(post: Pick<PostRow, 'id'>) {
  return getDb()
    .select()
    .from(postVersions)
    .where(eq(postVersions.postId, post.id))
    .orderBy(asc(postVersions.version));
}

async function reload(post: Pick<PostRow, 'id'>): Promise<PostRow> {
  const [row] = await getDb().select().from(posts).where(eq(posts.id, post.id));
  if (row === undefined) {
    throw new Error('post sumiu');
  }
  return row;
}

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

describe('criar post (CreatePost, POSTS-039 a POSTS-042)', () => {
  it('carrossel de 5 mídias nasce rascunho, versão 1, posições 0–4 e snapshot com 5 itens (POSTS-256, POSTS-265)', async () => {
    const { client, ctx, account, user } = await setup();
    const media = await images(client, 5);
    const result = await savePostDraft(
      ctx,
      form({
        clientUlid: client.ulid,
        type: PostType.Carousel,
        socialAccount: account.ulid,
        scheduledAt: '2026-03-15T18:00',
        media: media.map((asset) => asset.ulid),
      }),
      { mode: 'save' },
    );
    const post = result.post;
    expect(result.created).toBe(true);
    expect(post).toMatchObject({
      status: PostStatus.Draft,
      approvalStatus: ApprovalStatus.Pending,
      currentVersion: 1,
      approvedVersion: null,
      type: PostType.Carousel,
      socialAccountId: account.id,
      createdBy: user.id,
      siblingGroupId: null,
    });
    // "15/03 18:00" em Brasília vai ao banco como 21:00 UTC e volta igual (POSTS-257).
    expect(post.scheduledAt?.toISOString()).toBe('2026-03-15T21:00:00.000Z');
    expect(formatDateTime(post.scheduledAt, client.timezone)).toBe('15/03/2026 18:00');
    const rows = await mediaOf(post);
    expect(rows.map((row) => row.position)).toEqual([0, 1, 2, 3, 4]);
    expect(rows.map((row) => row.mediaAssetId)).toEqual(media.map((asset) => asset.id));
    const [version, ...rest] = await versionsOf(post);
    expect(rest).toHaveLength(0);
    expect(version).toMatchObject({
      version: 1,
      changeSummary: 'Rascunho criado',
      createdBy: user.id,
    });
    const snapshot = version?.snapshot as { media: Array<Record<string, unknown>>; status: string };
    expect(snapshot.status).toBe('draft');
    expect(snapshot.media).toHaveLength(5);
    expect(snapshot.media[0]).toMatchObject({
      media_asset_id: media[0]?.id,
      position: 0,
      filename: media[0]?.filename,
      checksum: media[0]?.checksum,
    });
  });

  it('cliente que dispensou aprovação: o post nasce "Sem aprovação"; sem configuração salva, pendente (POSTS-264, CLIENTES-016)', async () => {
    const free = await createClient({ settings: { approvalRequired: false } });
    const plain = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [free, plain] });
    const ctx = await contextFor(gestor);
    const a = await savePostDraft(ctx, form({ clientUlid: free.ulid }), { mode: 'save' });
    const b = await savePostDraft(ctx, form({ clientUlid: plain.ulid }), { mode: 'save' });
    expect(a.post.approvalStatus).toBe(ApprovalStatus.NotRequired);
    expect(b.post.approvalStatus).toBe(ApprovalStatus.Pending);
  });

  it('auditoria "created" com as colunas do Post (POSTS-009, POSTS-208)', async () => {
    const { client, ctx, user } = await setup();
    const { post } = await savePostDraft(ctx, form({ clientUlid: client.ulid }), { mode: 'save' });
    const [entry] = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.subjectType, MorphType.Post), eq(activityLog.subjectId, post.id)));
    expect(entry).toMatchObject({ logName: 'Post', event: 'created', causerId: user.id });
    const properties = entry?.properties as { attributes: Record<string, unknown> } | undefined;
    expect(properties?.attributes).toMatchObject({
      caption: 'Legenda',
      status: 'draft',
      type: 'feed_image',
      current_version: 1,
    });
  });

  it('colunas internas nunca vêm do formulário; versões antigas não mudam (POSTS-007, POSTS-012)', async () => {
    const { client, ctx } = await setup();
    const input = {
      ...form({ clientUlid: client.ulid, caption: 'Primeira' }),
      status: 'approved',
      currentVersion: '9',
      approvedVersion: '9',
      ulid: '01J0000000000000000000000Z',
      publishAttempts: '4',
    };
    const { post } = await savePostDraft(ctx, input, { mode: 'save' });
    expect(post).toMatchObject({
      status: PostStatus.Draft,
      currentVersion: 1,
      approvedVersion: null,
      publishAttempts: 0,
    });
    expect(post.ulid).not.toBe('01J0000000000000000000000Z');
    const [v1] = await versionsOf(post);
    await savePostDraft(ctx, form({ postUlid: post.ulid, caption: 'Segunda' }), { mode: 'save' });
    const [again, v2] = await versionsOf(post);
    expect(again).toEqual(v1);
    expect((again?.snapshot as { caption?: string } | undefined)?.caption).toBe('Primeira');
    expect((v2?.snapshot as { caption?: string } | undefined)?.caption).toBe('Segunda');
  });

  it('texto com NUL e marcas de direção não dá erro 500: sai limpo', async () => {
    const { client, ctx } = await setup();
    const { post } = await savePostDraft(
      ctx,
      form({ clientUlid: client.ulid, caption: 'Oi\u0000 mundo‮', firstComment: '\u0000' }),
      { mode: 'save' },
    );
    expect(post.caption).toBe('Oi mundo');
    expect(post.firstComment).toBeNull();
  });
});

describe('mídia do post (SyncPostMedia, POSTS-042 a POSTS-044, POSTS-325)', () => {
  it('carrossel recusa o 11º item com "no máximo 10" (POSTS-258); Reel diz "1 mídia" (POSTS-137)', async () => {
    const { client, ctx } = await setup();
    const media = await images(client, 11);
    const error = await rejection(
      savePostDraft(
        ctx,
        form({ clientUlid: client.ulid, type: PostType.Carousel, media: media.map((m) => m.ulid) }),
        { mode: 'save' },
      ),
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors.media).toEqual([
      'Carrossel aceita no máximo 10 itens.',
    ]);
    const reel = await rejection(
      savePostDraft(
        ctx,
        form({
          clientUlid: client.ulid,
          type: PostType.Reel,
          media: media.slice(0, 2).map((m) => m.ulid),
        }),
        { mode: 'save' },
      ),
    );
    expect((reel as ValidationError).fieldErrors.media).toEqual(['Reel aceita no máximo 1 mídia.']);
    expect(await getDb().select().from(posts)).toHaveLength(0);
  });

  it('mídia de outro cliente nunca entra, nem excluída (POSTS-259, POSTS-163, POSTS-325, MIDIA-385)', async () => {
    const { client, ctx } = await setup();
    const other = await createClient();
    const foreign = await createMediaAsset({ clientId: other.id });
    const foreignDeleted = await createMediaAsset({ clientId: other.id, deletedAt: new Date() });
    for (const asset of [foreign, foreignDeleted]) {
      const error = await rejection(
        savePostDraft(ctx, form({ clientUlid: client.ulid, media: [asset.ulid] }), {
          mode: 'save',
        }),
      );
      expect((error as ValidationError).fieldErrors.media).toEqual([
        'Há mídia de outro cliente nesta seleção.',
      ]);
    }
  });

  it('mídia repetida, excluída ou inexistente: mensagem no campo, nunca erro de banco', async () => {
    const { client, ctx } = await setup();
    const [a] = await images(client, 1);
    const deleted = await createMediaAsset({
      clientId: client.id,
      filename: 'velha.jpg',
      deletedAt: new Date(),
    });
    const cases: Array<[string[], string]> = [
      [[a?.ulid ?? '', a?.ulid ?? ''], 'A mesma mídia foi adicionada duas vezes.'],
      [
        [deleted.ulid],
        'A mídia "velha.jpg" foi excluída da biblioteca. Remova-a do post e escolha outra.',
      ],
      [
        ['01J0000000000000000000000Z'],
        'Uma das mídias escolhidas não existe mais. Remova-a da seleção e escolha outra na biblioteca.',
      ],
      [
        ['nao-e-ulid'],
        'Uma das mídias escolhidas não existe mais. Remova-a da seleção e escolha outra na biblioteca.',
      ],
    ];
    for (const [ulids, message] of cases) {
      const error = await rejection(
        savePostDraft(
          ctx,
          form({ clientUlid: client.ulid, type: PostType.Carousel, media: ulids }),
          { mode: 'save' },
        ),
      );
      expect((error as ValidationError).fieldErrors.media, message).toEqual([message]);
    }
  });

  it('reordenar não colide no índice único e mantém texto alternativo e capa da mídia que fica (POSTS-044, POSTS-243)', async () => {
    const { client } = await setup();
    const [a, b, c] = await images(client, 3);
    if (!a || !b || !c) throw new Error('mídias');
    const post = await createPost({ clientId: client.id, type: PostType.Carousel });
    await attachMediaToPost(post, a, {
      altText: 'Primeira',
      thumbnailOffsetMs: 1500,
      coverPath: 'capa.webp',
    });
    await attachMediaToPost(post, b);
    const changed = await syncPostMedia(getDb(), post, [
      { mediaAssetId: b.id },
      { mediaAssetId: a.id },
      { mediaAssetId: c.id },
    ]);
    expect(changed).toBe(true);
    const rows = await mediaOf(post);
    expect(rows.map((row) => [row.mediaAssetId, row.position])).toEqual([
      [b.id, 0],
      [a.id, 1],
      [c.id, 2],
    ]);
    expect(rows[1]).toMatchObject({
      altText: 'Primeira',
      thumbnailOffsetMs: 1500,
      coverPath: 'capa.webp',
    });
  });

  it('a mesma lista não recria as linhas (POSTS-342)', async () => {
    const { client, ctx } = await setup();
    const media = await images(client, 2);
    const { post } = await savePostDraft(
      ctx,
      form({ clientUlid: client.ulid, type: PostType.Carousel, media: media.map((m) => m.ulid) }),
      { mode: 'save' },
    );
    const before = await mediaOf(post);
    const again = await savePostDraft(
      ctx,
      form({
        postUlid: post.ulid,
        type: PostType.Carousel,
        media: media.map((m) => m.ulid),
      }),
      { mode: 'autosave' },
    );
    expect(again.versionCreated).toBe(false);
    expect((await mediaOf(post)).map((row) => row.id)).toEqual(before.map((row) => row.id));
  });
});

describe('editar (UpdatePost, POSTS-047 a POSTS-052)', () => {
  it('editar post aprovado devolve ao cliente, anula a aprovação e revoga os links da versão anterior (POSTS-260, POSTS-051)', async () => {
    const { client, ctx } = await setup();
    const post = await createPost({ clientId: client.id, state: 'approved', caption: 'Antes' });
    const { link: bound } = await createApprovalLink({ post });
    const { link: unbound } = await createApprovalLink({ post, boundVersion: null });
    const result = await savePostDraft(
      ctx,
      form({ postUlid: post.ulid, caption: 'Depois', scheduledAt: '' }),
      { mode: 'autosave' },
    );
    expect(result).toMatchObject({ versionCreated: true, returnedToClient: true });
    const after = await reload(post);
    expect(after).toMatchObject({
      status: PostStatus.AwaitingClient,
      approvalStatus: ApprovalStatus.Pending,
      approvedVersion: null,
      currentVersion: 2,
      caption: 'Depois',
    });
    const links = await getDb()
      .select()
      .from(approvalLinks)
      .where(eq(approvalLinks.postId, post.id));
    for (const link of links) {
      expect(
        link.revokedAt,
        link.id === bound.id ? 'link preso à v1' : 'link sem versão',
      ).not.toBeNull();
    }
    expect(links.map((link) => link.id).sort()).toEqual([bound.id, unbound.id].sort());
    const versions = await versionsOf(post);
    expect(versions.at(-1)).toMatchObject({ version: 2, changeSummary: 'Conteúdo alterado' });
    const snapshot = versions.at(-1)?.snapshot as { status: string } | undefined;
    expect(snapshot?.status).toBe('awaiting_client');
  });

  it('edição que não muda o conteúdo não gera versão nem muda o status (POSTS-261, POSTS-049)', async () => {
    const { client, ctx } = await setup();
    const post = await createPost({
      clientId: client.id,
      state: 'approved',
      caption: 'Igual',
      scheduledAt: null,
    });
    const result = await savePostDraft(ctx, form({ postUlid: post.ulid, caption: 'Igual' }), {
      mode: 'autosave',
    });
    expect(result.versionCreated).toBe(false);
    expect(await reload(post)).toMatchObject({ currentVersion: 1, status: PostStatus.Approved });
    expect(await versionsOf(post)).toHaveLength(0);
  });

  it('trocar só a campanha grava sem versão nova (POSTS-217)', async () => {
    const { client, ctx } = await setup();
    const campaign = await createCampaign({ clientId: client.id });
    const post = await createPost({ clientId: client.id, caption: 'Oi', scheduledAt: null });
    const result = await savePostDraft(
      ctx,
      form({ postUlid: post.ulid, caption: 'Oi', campaign: campaign.ulid }),
      { mode: 'autosave' },
    );
    expect(result.versionCreated).toBe(false);
    expect(await reload(post)).toMatchObject({ campaignId: campaign.id, currentVersion: 1 });
  });

  it('rascunho editado ganha versão 2 sem mudar status; o autor não muda; campo vazio limpa (POSTS-050, POSTS-052, POSTS-215, POSTS-216)', async () => {
    const { client, ctx, account } = await setup();
    const author = await createUser({ role: RoleName.Criador, clients: [client] });
    const campaign = await createCampaign({ clientId: client.id });
    const [asset] = await images(client, 1);
    if (!asset) throw new Error('mídia');
    const post = await createPost({
      clientId: client.id,
      createdBy: author.id,
      caption: 'Com tudo',
      firstComment: 'Comentário',
      socialAccountId: account.id,
      campaignId: campaign.id,
    });
    await attachMediaToPost(post, asset);
    const result = await savePostDraft(ctx, form({ postUlid: post.ulid, caption: '' }), {
      mode: 'autosave',
    });
    expect(result.versionCreated).toBe(true);
    expect(await reload(post)).toMatchObject({
      status: PostStatus.Draft,
      currentVersion: 2,
      createdBy: author.id,
      caption: null,
      firstComment: null,
      socialAccountId: null,
      campaignId: null,
      scheduledAt: null,
    });
    expect(await mediaOf(post)).toHaveLength(0);
  });

  it('data gravada com segundos não vira "conteúdo alterado" no salvamento seguinte (POSTS-339)', async () => {
    const { client, ctx } = await setup();
    const post = await createPost({
      clientId: client.id,
      caption: 'Oi',
      scheduledAt: new Date('2026-03-15T21:00:37.250Z'),
    });
    const result = await savePostDraft(
      ctx,
      form({ postUlid: post.ulid, caption: 'Oi', scheduledAt: '2026-03-15T18:00' }),
      { mode: 'autosave' },
    );
    expect(result.versionCreated).toBe(false);
    expect((await reload(post)).scheduledAt?.toISOString()).toBe('2026-03-15T21:00:37.250Z');
  });

  it('post "Falhou" de cliente com aprovação volta para rascunho ao mudar o conteúdo, sem a falha (POSTS-309)', async () => {
    const { client, ctx } = await setup();
    const post = await createPost({
      clientId: client.id,
      state: 'failed',
      caption: 'A',
      approvedVersion: 1,
    });
    await savePostDraft(ctx, form({ postUlid: post.ulid, caption: 'B' }), { mode: 'autosave' });
    expect(await reload(post)).toMatchObject({
      status: PostStatus.Draft,
      approvalStatus: ApprovalStatus.Pending,
      approvedVersion: null,
      currentVersion: 2,
      lastError: null,
      lastErrorIsPermanent: false,
      publishAttempts: 0,
    });
  });

  it('versão desatualizada na tela: recusa com a explicação em vez de sobrescrever (POSTS-331)', async () => {
    const { client, ctx } = await setup();
    const post = await createPost({ clientId: client.id, currentVersion: 3, caption: 'Atual' });
    const error = await rejection(
      savePostDraft(ctx, form({ postUlid: post.ulid, caption: 'Velha', expectedVersion: '2' }), {
        mode: 'autosave',
      }),
    );
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).status).toBe(409);
    expect((error as DomainError).message).toContain('agora está na versão 3');
    expect((await reload(post)).caption).toBe('Atual');
  });

  it('post que não se edita mais (publicado): a frase do status, 409 (POSTS-332, POSTS-144)', async () => {
    const { client, ctx } = await setup();
    const post = await createPost({ clientId: client.id, state: 'published' });
    const error = await rejection(
      savePostDraft(ctx, form({ postUlid: post.ulid }), { mode: 'autosave' }),
    );
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).message).toBe(
      'Este post está publicado e não pode mais ser editado.',
    );
  });

  it('auditoria "updated" só com o que mudou (POSTS-208)', async () => {
    const { client, ctx } = await setup();
    const post = await createPost({ clientId: client.id, caption: 'Antes', scheduledAt: null });
    await savePostDraft(ctx, form({ postUlid: post.ulid, caption: 'Depois' }), { mode: 'save' });
    const [entry] = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.subjectId, post.id), eq(activityLog.event, 'updated')));
    expect(entry?.properties).toEqual({
      attributes: { caption: 'Depois', current_version: 2 },
      old: { caption: 'Antes', current_version: 1 },
    });
  });
});

describe('referências do cliente, data e isolamento (POSTS-147 a POSTS-150, POSTS-226, POSTS-247)', () => {
  it('conta e campanha de outro cliente são recusadas no campo, sem dizer de quem são', async () => {
    const { client, ctx } = await setup();
    const other = await createClient();
    const foreignAccount = await createSocialAccount({ clientId: other.id });
    const foreignCampaign = await createCampaign({ clientId: other.id });
    const a = await rejection(
      savePostDraft(ctx, form({ clientUlid: client.ulid, socialAccount: foreignAccount.ulid }), {
        mode: 'save',
      }),
    );
    expect((a as ValidationError).fieldErrors.socialAccount?.[0]).toContain('não é deste cliente');
    const b = await rejection(
      savePostDraft(ctx, form({ clientUlid: client.ulid, campaign: foreignCampaign.ulid }), {
        mode: 'save',
      }),
    );
    expect((b as ValidationError).fieldErrors.campaign?.[0]).toContain('não é deste cliente');
  });

  it('criador não põe nem muda a data, mas edita o resto de um post com data (POSTS-226, POSTS-159)', async () => {
    const { client, ctx } = await setup(RoleName.Criador);
    const denied = await rejection(
      savePostDraft(ctx, form({ clientUlid: client.ulid, scheduledAt: '2026-12-20T10:00' }), {
        mode: 'save',
      }),
    );
    expect((denied as ValidationError).fieldErrors.scheduledAt).toEqual([
      'Seu papel não define nem muda a data de publicação: deixe "Agendar para" como estava e peça a um gestor para agendar o post.',
    ]);
    const post = await createPost({
      clientId: client.id,
      caption: 'A',
      scheduledAt: new Date('2026-12-20T13:00:00Z'),
    });
    const ok = await savePostDraft(
      ctx,
      form({ postUlid: post.ulid, caption: 'B', scheduledAt: '2026-12-20T10:00' }),
      { mode: 'autosave' },
    );
    expect(ok.post.caption).toBe('B');
    const moved = await rejection(
      savePostDraft(
        ctx,
        form({ postUlid: post.ulid, caption: 'B', scheduledAt: '2026-12-21T10:00' }),
        {
          mode: 'autosave',
        },
      ),
    );
    expect(moved).toBeInstanceOf(ValidationError);
  });

  it('data em outro formato é recusada no campo (POSTS-333)', async () => {
    const { client, ctx } = await setup();
    const error = await rejection(
      savePostDraft(ctx, form({ clientUlid: client.ulid, scheduledAt: '2026-03-15T18:00Z' }), {
        mode: 'save',
      }),
    );
    expect((error as ValidationError).fieldErrors.scheduledAt?.[0]).toContain('não é válida');
    const impossible = await rejection(
      savePostDraft(ctx, form({ clientUlid: client.ulid, scheduledAt: '2026-02-30T10:00' }), {
        mode: 'save',
      }),
    );
    expect((impossible as ValidationError).fieldErrors.scheduledAt?.[0]).toContain('não é válida');
  });

  it('post na 2ª ocorrência de um horário repetido: salvar sem tocar na data mantém a data, para o criador e o gestor (POSTS-333, POSTS-339)', async () => {
    const NY = 'America/New_York';
    const client = await createClient({ timezone: NY });
    const criador = await contextFor(
      await createUser({ role: RoleName.Criador, clients: [client] }),
    );
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [client] }));
    // 01/11/2026 06:30 UTC = 01:30 EST: a segunda vez que o relógio de Nova York marca 01:30.
    const second = new Date('2026-11-01T06:30:00Z');
    const shown = toLocalInputIn(second, NY);
    expect(shown).toBe('2026-11-01T01:30');
    const post = await createPost({
      clientId: client.id,
      caption: 'A',
      scheduledAt: second,
      state: 'approved',
    });
    // Gestor salva sem mudar nada: sem versão, a aprovação continua (antes: a data andava 1 h e o post voltava ao cliente).
    const untouched = await savePostDraft(
      gestor,
      form({ postUlid: post.ulid, caption: 'A', scheduledAt: shown }),
      { mode: 'autosave' },
    );
    expect(untouched.versionCreated).toBe(false);
    expect(untouched.post.scheduledAt?.toISOString()).toBe(second.toISOString());
    expect(untouched.post.status).toBe(PostStatus.Approved);
    // Criador edita a legenda com a mesma data na tela: salva (antes: "Seu papel não define nem muda a data...").
    const byCriador = await savePostDraft(
      criador,
      form({ postUlid: post.ulid, caption: 'B', scheduledAt: shown }),
      { mode: 'autosave' },
    );
    expect(byCriador.post.caption).toBe('B');
    expect(byCriador.post.scheduledAt?.toISOString()).toBe(second.toISOString());
    // Mudar de verdade continua valendo a regra fixa (o repetido digitado é a 1ª ocorrência).
    const moved = await savePostDraft(
      gestor,
      form({ postUlid: post.ulid, caption: 'B', scheduledAt: '2026-11-01T01:45' }),
      { mode: 'save' },
    );
    expect(moved.post.scheduledAt?.toISOString()).toBe('2026-11-01T05:45:00.000Z');
  });

  it('data fora da faixa que o banco grava (31/12/9999 21:00 em São Paulo = ano 10000 UTC): erro no campo, nunca erro de banco', async () => {
    const { client, ctx } = await setup();
    const error = await rejection(
      savePostDraft(ctx, form({ clientUlid: client.ulid, scheduledAt: '9999-12-31T21:00' }), {
        mode: 'save',
      }),
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors.scheduledAt?.[0]).toContain('não é válida');
    const last = await savePostDraft(
      ctx,
      form({ clientUlid: client.ulid, scheduledAt: '9999-12-31T20:59' }),
      { mode: 'save' },
    );
    expect(last.post.scheduledAt?.toISOString()).toBe('9999-12-31T23:59:00.000Z');
  });

  it('post de outro cliente por ULID → 403; cliente alheio no post novo → 403; excluído → 404 (POSTS-148, POSTS-285)', async () => {
    const { ctx } = await setup(RoleName.Criador);
    const other = await createClient();
    const foreign = await createPost({ clientId: other.id });
    expect(
      await rejection(savePostDraft(ctx, form({ postUlid: foreign.ulid }), { mode: 'autosave' })),
    ).toBeInstanceOf(ForbiddenError);
    expect(
      await rejection(savePostDraft(ctx, form({ clientUlid: other.ulid }), { mode: 'save' })),
    ).toBeInstanceOf(ForbiddenError);
    const deleted = await createPost({ clientId: other.id, deletedAt: new Date() });
    expect(
      await rejection(savePostDraft(ctx, form({ postUlid: deleted.ulid }), { mode: 'autosave' })),
    ).toBeInstanceOf(NotFoundError);
  });

  it('usuário do cliente e quem não tem papel não criam post', async () => {
    const client = await createClient();
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const nobody = await createUser({ clients: [{ client, role: RoleName.Gestor }] });
    for (const user of [approver, nobody] as UserRow[]) {
      const error = await rejection(
        savePostDraft(await contextFor(user), form({ clientUlid: client.ulid }), { mode: 'save' }),
      );
      expect(error).toBeInstanceOf(ForbiddenError);
    }
  });
});

describe('publicar em várias contas (POSTS-078 a POSTS-080, POSTS-341)', () => {
  it('conta principal + 1 extra → 2 posts; o irmão aponta para o principal, rascunho, mesma mídia (POSTS-275)', async () => {
    const { client, ctx, account } = await setup();
    const second = await createSocialAccount({ clientId: client.id, username: 'acme_loja' });
    const [asset] = await images(client, 1);
    if (!asset) throw new Error('mídia');
    const result = await savePostDraft(
      ctx,
      form({
        clientUlid: client.ulid,
        socialAccount: account.ulid,
        media: [asset.ulid],
        extraAccounts: [second.ulid, account.ulid],
      }),
      { mode: 'save' },
    );
    expect(result.siblings).toHaveLength(1);
    const all = await getDb().select().from(posts).orderBy(asc(posts.id));
    expect(all).toHaveLength(2);
    const [main, sibling] = all;
    expect(main).toMatchObject({ socialAccountId: account.id, siblingGroupId: null });
    expect(sibling).toMatchObject({
      socialAccountId: second.id,
      siblingGroupId: main?.id,
      status: PostStatus.Draft,
      caption: 'Legenda',
      currentVersion: 1,
    });
    if (!sibling) throw new Error('irmão');
    expect(await mediaOf(sibling)).toHaveLength(1);
    expect((await versionsOf(sibling))[0]?.changeSummary).toBe('Rascunho criado');
  });

  it('o salvamento automático não cria irmãos; o "Salvar rascunho" seguinte cria uma vez só', async () => {
    const { client, ctx, account } = await setup();
    const second = await createSocialAccount({ clientId: client.id });
    const auto = await savePostDraft(
      ctx,
      form({ clientUlid: client.ulid, socialAccount: account.ulid, extraAccounts: [second.ulid] }),
      { mode: 'autosave' },
    );
    expect(auto.siblings).toHaveLength(0);
    const saved = await savePostDraft(
      ctx,
      form({
        postUlid: auto.post.ulid,
        socialAccount: account.ulid,
        caption: 'Conteúdo final',
        extraAccounts: [second.ulid],
      }),
      { mode: 'save' },
    );
    expect(saved.siblings).toHaveLength(1);
    expect(saved.siblings[0]?.caption).toBe('Conteúdo final');
    const again = await rejection(
      savePostDraft(
        ctx,
        form({
          postUlid: auto.post.ulid,
          socialAccount: account.ulid,
          caption: 'Conteúdo final',
          extraAccounts: [second.ulid],
        }),
        { mode: 'save' },
      ),
    );
    expect((again as ValidationError).fieldErrors.extraAccounts?.[0]).toContain('já foram criados');
  });

  it('createPostRecord direto: o irmão herda o grupo do principal', async () => {
    const { client, ctx, user } = await setup();
    const main = await createPost({ clientId: client.id });
    const sibling = await createPostRecord(
      getDb(),
      ctx,
      {
        clientId: client.id,
        type: PostType.FeedImage,
        caption: null,
        firstComment: null,
        socialAccountId: null,
        campaignId: null,
        scheduledAt: null,
        media: [],
        createdBy: user.id,
      },
      { siblingGroupId: main.id },
    );
    expect(sibling).toMatchObject({ siblingGroupId: main.id, status: PostStatus.Draft });
    expect((await versionsOf(sibling))[0]?.version).toBe(1);
  });
});
