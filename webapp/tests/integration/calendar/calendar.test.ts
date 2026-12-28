import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { moverPostParaDia } from '@/app/_actions/calendar';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import type { RequestContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import { clients, posts, postVersions } from '@/server/db/schema';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { movePostToDay } from '@/server/modules/calendar/actions/move-post-to-day';
import { getCalendarPage } from '@/server/modules/calendar/queries';
import { ApprovalStatus, ClientStatus, PostStatus, PostType, RoleName } from '@/shared/enums';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import { CALENDAR_MESSAGES } from '@/shared/rules/calendar';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  attachUserToClient,
  createCampaign,
  createClient,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createUser,
  type PostRow,
} from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh,
}));

/**
 * Calendário editorial (`tests/Feature/Posts/CalendarTest.php` e o que o
 * Laravel não testava): consultas por período no fuso do cliente, filtros,
 * visão agregada e isolamento entre clientes, e o "mover para o dia" (o
 * arrastar e o menu "Reagendar") com as regras do reagendamento. `now` é
 * sempre injetado: nada depende da data do dia.
 */

const NOW = new Date('2026-04-01T15:00:00Z');
const at = (iso: string) => new Date(iso);

async function gestorOf(timezone = 'America/Sao_Paulo') {
  const client = await createClient({ timezone, name: 'Acme Café' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  return { client, gestor, ctx: await contextFor(gestor) };
}

async function reload(post: Pick<PostRow, 'id'>): Promise<PostRow> {
  const [row] = await getDb().select().from(posts).where(eq(posts.id, post.id));
  if (row === undefined) {
    throw new Error('post sumiu');
  }
  return row;
}

async function versions(post: Pick<PostRow, 'id'>) {
  return getDb()
    .select({ version: postVersions.version, summary: postVersions.changeSummary })
    .from(postVersions)
    .where(eq(postVersions.postId, post.id))
    .orderBy(asc(postVersions.version));
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('era para falhar');
}

function page(ctx: RequestContext, params: Record<string, string> = {}, now = NOW) {
  return getCalendarPage(ctx, params, now);
}

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  refresh.mockClear();
});

describe('período e dia no fuso do cliente (POSTS-088, POSTS-091, POSTS-094)', () => {
  it('post das 00:30 UTC de 02/04 cai em 01/04 em Brasília (POSTS-276, TELAS-295)', async () => {
    const { client, ctx } = await gestorOf();
    const post = await createPost({ clientId: client.id, scheduledAt: at('2026-04-02T00:30:00Z') });

    const calendar = await page(ctx, { cliente: client.ulid, anchor: '2026-04-01' });
    const item = calendar.posts.find((candidate) => candidate.ulid === post.ulid);
    expect(item?.dayKey).toBe('2026-04-01');
    expect(item?.timeLabel).toBe('21:30');
    expect(item?.dateTimeLabel).toBe('01/04/2026 21:30');
    expect(calendar.posts.some((candidate) => candidate.dayKey === '2026-04-02')).toBe(false);
  });

  it('Mês: 42 dias de segunda a domingo, hoje no fuso do cliente e os dias de fora do mês', async () => {
    const { client, ctx } = await gestorOf();
    // 02:00 UTC de 16/03 ainda é 15/03 em Brasília.
    const calendar = await page(
      ctx,
      { cliente: client.ulid, anchor: '2026-03-10' },
      at('2026-03-16T02:00:00Z'),
    );
    expect(calendar.periodLabel).toBe('Março de 2026');
    expect(calendar.days).toHaveLength(42);
    expect(calendar.days[0]).toMatchObject({
      key: '2026-02-23',
      dayNumber: 23,
      outsideMonth: true,
      heading: 'seg, 23 de fevereiro',
    });
    expect(calendar.days.at(-1)).toMatchObject({ key: '2026-04-05', outsideMonth: true });
    expect(calendar.days.filter((day) => day.isToday).map((day) => day.key)).toEqual([
      '2026-03-15',
    ]);
    expect(calendar.todayKey).toBe('2026-03-15');
    expect(calendar.timeZoneLabel).toBe('horário de Brasília');
  });

  it('as semanas das pontas entram; post sem data nunca aparece (POSTS-236, POSTS-238)', async () => {
    const { client, ctx } = await gestorOf();
    const edge = await createPost({ clientId: client.id, scheduledAt: at('2026-02-24T15:00:00Z') });
    const outside = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-02-22T15:00:00Z'),
    });
    const undated = await createPost({ clientId: client.id, scheduledAt: null });

    const calendar = await page(ctx, { cliente: client.ulid, anchor: '2026-03-10', view: 'lista' });
    const ulids = calendar.posts.map((item) => item.ulid);
    expect(ulids).toContain(edge.ulid);
    expect(ulids).not.toContain(outside.ulid);
    expect(ulids).not.toContain(undated.ulid);
  });

  it('ordem por agendamento e, no mesmo minuto, pela criação (POSTS-348)', async () => {
    const { client, ctx } = await gestorOf();
    const late = await createPost({ clientId: client.id, scheduledAt: at('2026-03-10T20:00:00Z') });
    const sameMinuteA = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-03-10T15:00:00Z'),
    });
    const sameMinuteB = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-03-10T15:00:00Z'),
    });
    const calendar = await page(ctx, { cliente: client.ulid, anchor: '2026-03-10' });
    expect(calendar.posts.map((item) => item.ulid)).toEqual([
      sameMinuteA.ulid,
      sameMinuteB.ulid,
      late.ulid,
    ]);
  });

  it('virada do horário de verão (Santiago): o dia de 25 horas e a meia-noite que não existe', async () => {
    const { client, ctx } = await gestorOf('America/Santiago');
    // 04/04/2026 23:30 acontece duas vezes (−03 e −04): as duas no dia 04.
    const firstOccurrence = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-04-05T02:30:00Z'),
    });
    const secondOccurrence = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-04-05T03:30:00Z'),
    });
    // 05/04 00:00 (−04) já é o dia 05.
    const midnight = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-04-05T04:00:00Z'),
    });
    const calendar = await page(ctx, {
      cliente: client.ulid,
      anchor: '2026-04-01',
      view: 'semana',
    });
    const byUlid = new Map(calendar.posts.map((item) => [item.ulid, item]));
    expect(byUlid.get(firstOccurrence.ulid)).toMatchObject({
      dayKey: '2026-04-04',
      timeLabel: '23:30',
    });
    expect(byUlid.get(secondOccurrence.ulid)).toMatchObject({
      dayKey: '2026-04-04',
      timeLabel: '23:30',
    });
    expect(byUlid.get(midnight.ulid)).toMatchObject({ dayKey: '2026-04-05', timeLabel: '00:00' });
    expect(calendar.periodLabel).toBe('30 mar – 05 abr 2026');

    // 06/09/2026 começa às 01:00 (04:00 UTC); 03:30 UTC ainda é 05/09 23:30.
    const lateSaturday = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-09-06T03:30:00Z'),
    });
    const sunday = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-09-06T04:00:00Z'),
    });
    const september = await page(ctx, {
      cliente: client.ulid,
      anchor: '2026-09-06',
      view: 'semana',
    });
    const sept = new Map(september.posts.map((item) => [item.ulid, item]));
    expect(sept.get(lateSaturday.ulid)).toMatchObject({ dayKey: '2026-09-05', timeLabel: '23:30' });
    expect(sept.get(sunday.ulid)).toMatchObject({ dayKey: '2026-09-06', timeLabel: '01:00' });
  });
});

describe('filtros (POSTS-093, POSTS-096, POSTS-279, TELAS-134)', () => {
  it('maio com 2 Reels e 1 publicado: 3; tipo Reel → 2; status Publicado → 1 (TELAS-298)', async () => {
    const { client, ctx } = await gestorOf();
    await createPost({
      clientId: client.id,
      type: PostType.Reel,
      scheduledAt: at('2026-05-10T15:00:00Z'),
    });
    await createPost({
      clientId: client.id,
      type: PostType.Reel,
      scheduledAt: at('2026-05-10T15:00:00Z'),
    });
    await createPost({
      clientId: client.id,
      type: PostType.FeedImage,
      state: 'published',
      scheduledAt: at('2026-05-12T15:00:00Z'),
    });
    const base = { cliente: client.ulid, anchor: '2026-05-01' };
    expect((await page(ctx, base)).posts).toHaveLength(3);
    expect((await page(ctx, { ...base, type: 'reel' })).posts).toHaveLength(2);
    const published = await page(ctx, { ...base, status: 'published' });
    expect(published.posts).toHaveLength(1);
    expect(published.filters.active).toBe(true);
    expect(published.hrefs.clearFilters).toBe(
      `/painel/calendario?cliente=${client.ulid}&anchor=2026-05-01`,
    );
    // Valor fora dos enums não filtra por algo que não existe (divergência de POSTS-315).
    const invalid = await page(ctx, { ...base, status: 'publicado', type: 'video' });
    expect(invalid.posts).toHaveLength(3);
    expect(invalid.query).toMatchObject({ status: 'todos', type: 'todos' });
    expect(invalid.filters.active).toBe(false);
  });

  it('opções: os 11 status e os 5 tipos; contas e campanhas só com cliente escolhido (POSTS-190)', async () => {
    const { client, ctx, gestor } = await gestorOf();
    const other = await createClient({ name: 'Bonsai Studio' });
    await attachUserToClient(gestor, other);
    await createSocialAccount({ clientId: client.id, username: 'Zeta_loja' });
    await createSocialAccount({ clientId: client.id, username: 'acme' });
    await createCampaign({
      clientId: client.id,
      name: 'Antiga',
      startsAt: at('2026-01-01T00:00:00Z'),
    });
    await createCampaign({
      clientId: client.id,
      name: 'Nova',
      startsAt: at('2026-06-01T00:00:00Z'),
    });
    await createCampaign({ clientId: client.id, name: 'Sem data', startsAt: null });
    const ctxBoth = await contextFor(gestor);

    const selected = await page(ctxBoth, { cliente: client.ulid });
    expect(selected.filters.status.map((option) => option.label)).toEqual(
      PostStatus.values.map((value) => PostStatus.label(value)),
    );
    expect(selected.filters.types.map((option) => option.label)).toEqual([
      'Imagem no feed',
      'Vídeo no feed',
      'Carrossel',
      'Reel',
      'Story',
    ]);
    expect(selected.filters.accounts.map((option) => option.label)).toEqual([
      '@acme',
      '@Zeta_loja',
    ]);
    expect(selected.filters.campaigns.map((option) => option.label)).toEqual([
      'Nova',
      'Antiga',
      'Sem data',
    ]);

    const aggregated = await page(ctxBoth, {});
    expect(aggregated.client).toBeNull();
    expect(aggregated.filters.accounts).toEqual([]);
    expect(aggregated.filters.campaigns).toEqual([]);

    // Com um cliente só, o calendário abre nele, com os filtros (divergência de POSTS-240).
    const single = await page(ctx, {});
    expect(single.client?.ulid).toBe(client.ulid);
    expect(single.filters.accounts).toHaveLength(2);
  });

  it('conta e campanha filtram só quando são do cliente escolhido (divergência de POSTS-330)', async () => {
    const { client, gestor } = await gestorOf();
    const other = await createClient({ name: 'Bonsai Studio' });
    await attachUserToClient(gestor, other);
    const ctxBoth = await contextFor(gestor);
    const account = await createSocialAccount({ clientId: client.id, username: 'acme' });
    const otherAccount = await createSocialAccount({ clientId: other.id, username: 'bonsai' });
    const campaign = await createCampaign({ clientId: client.id, name: 'Lançamento' });
    const withAccount = await createPost({
      clientId: client.id,
      socialAccountId: account.id,
      campaignId: campaign.id,
      scheduledAt: at('2026-05-10T15:00:00Z'),
    });
    await createPost({ clientId: client.id, scheduledAt: at('2026-05-11T15:00:00Z') });
    await createPost({
      clientId: other.id,
      socialAccountId: otherAccount.id,
      scheduledAt: at('2026-05-11T15:00:00Z'),
    });
    const base = { cliente: client.ulid, anchor: '2026-05-01' };

    const byAccount = await page(ctxBoth, { ...base, accountId: account.ulid });
    expect(byAccount.posts.map((item) => item.ulid)).toEqual([withAccount.ulid]);
    expect(byAccount.posts[0]?.accountLabel).toBe('@acme');
    const byCampaign = await page(ctxBoth, { ...base, campaignId: campaign.ulid });
    expect(byCampaign.posts.map((item) => item.ulid)).toEqual([withAccount.ulid]);

    // Conta de outro cliente: ignorada (e sai do estado e dos links).
    const foreign = await page(ctxBoth, { ...base, accountId: otherAccount.ulid });
    expect(foreign.posts).toHaveLength(2);
    expect(foreign.query.accountId).toBeNull();
    expect(foreign.hrefs.next).not.toContain('accountId');
    // Visão agregada: sem filtro de conta, mesmo com a conta na URL.
    const aggregated = await page(ctxBoth, { anchor: '2026-05-01', accountId: account.ulid });
    expect(aggregated.posts).toHaveLength(3);
    expect(aggregated.query.accountId).toBeNull();
  });
});

describe('Grade de feed (POSTS-093, POSTS-280, TELAS-139)', () => {
  it('só o que já foi publicado, do mais recente ao mais antigo, nos 6 meses até o mês da âncora (TELAS-299)', async () => {
    const { client, ctx } = await gestorOf();
    const media = await createMediaAsset({
      clientId: client.id,
      localThumbPath: 'clients/1/derivados/x-thumb.webp',
    });
    const second = await createMediaAsset({ clientId: client.id });
    const older = await createPost({
      clientId: client.id,
      state: 'published',
      publishedAt: at('2026-01-10T15:00:00Z'),
    });
    const newer = await createPost({
      clientId: client.id,
      state: 'published',
      publishedAt: at('2026-03-20T15:00:00Z'),
    });
    await attachMediaToPost(newer, media);
    await attachMediaToPost(newer, second);
    await createPost({ clientId: client.id });
    await createPost({ clientId: client.id });
    const tooOld = await createPost({
      clientId: client.id,
      state: 'published',
      publishedAt: at('2025-09-30T15:00:00Z'),
    });

    const grid = await page(ctx, { cliente: client.ulid, view: 'grade', anchor: '2026-03-15' });
    expect(grid.periodLabel).toBe('Outubro de 2025 a março de 2026');
    expect(grid.days).toEqual([]);
    expect(grid.posts.map((item) => item.ulid)).toEqual([newer.ulid, older.ulid]);
    expect(grid.posts.map((item) => item.ulid)).not.toContain(tooOld.ulid);
    expect(grid.posts[0]).toMatchObject({
      publishedLabel: '20/03/2026',
      mediaCount: 2,
      thumb: { url: MEDIA_ROUTES.file(media.ulid, 'miniatura'), isVideo: false },
    });
    // A seta volta um mês e o post antigo entra na janela.
    expect(grid.hrefs.previous).toBe(
      `/painel/calendario?cliente=${client.ulid}&view=grade&anchor=2026-02-15`,
    );
    const earlier = await page(ctx, { cliente: client.ulid, view: 'grade', anchor: '2026-02-15' });
    expect(earlier.posts.map((item) => item.ulid)).toContain(tooOld.ulid);
    // Status diferente de publicado: grade vazia (os filtros valem, POSTS-234).
    expect(
      (
        await page(ctx, {
          cliente: client.ulid,
          view: 'grade',
          anchor: '2026-03-15',
          status: 'draft',
        })
      ).posts,
    ).toEqual([]);
  });
});

describe('visão agregada e isolamento (POSTS-161, TELAS-105)', () => {
  it('sem cliente escolhido, junta os clientes acessíveis do gestor (POSTS-281, TELAS-300)', async () => {
    const { client, gestor } = await gestorOf();
    const second = await createClient({ name: 'Bonsai Studio' });
    await attachUserToClient(gestor, second);
    const ctx = await contextFor(gestor);
    const a = await createPost({ clientId: client.id, scheduledAt: at('2026-06-10T15:00:00Z') });
    const b = await createPost({ clientId: second.id, scheduledAt: at('2026-06-11T15:00:00Z') });

    const calendar = await page(ctx, { anchor: '2026-06-01' });
    expect(calendar.client).toBeNull();
    expect(calendar.posts.map((item) => item.ulid)).toEqual([a.ulid, b.ulid]);
    expect(calendar.posts.map((item) => item.clientName)).toEqual(['Acme Café', 'Bonsai Studio']);
    expect(calendar.clientOptions.map((option) => option.name)).toEqual([
      'Acme Café',
      'Bonsai Studio',
    ]);
  });

  it('nunca mostra post de cliente alheio, nem de cliente arquivado (POSTS-282, TELAS-301)', async () => {
    const { ctx } = await gestorOf();
    const foreign = await createClient({ name: 'Alheio' });
    for (let i = 0; i < 3; i++) {
      await createPost({ clientId: foreign.id, scheduledAt: at('2026-07-10T15:00:00Z') });
    }
    expect((await page(ctx, { anchor: '2026-07-01' })).posts).toEqual([]);

    // O owner vê todos os clientes, menos os arquivados (soft delete).
    const owner = await createUser({ role: RoleName.Owner });
    const ownerCtx = await contextFor(owner);
    expect((await page(ownerCtx, { anchor: '2026-07-01' })).posts).toHaveLength(3);
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, foreign.id));
    expect((await page(ownerCtx, { anchor: '2026-07-01' })).posts).toEqual([]);
  });

  it('clientes pausados e encerrados entram no seletor, por nome; arquivados não (POSTS-322, POSTS-348)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await createClient({ name: 'Zeta', status: ClientStatus.Paused });
    await createClient({ name: 'Ágape', status: ClientStatus.Churned });
    await createClient({ name: 'beta' });
    await createClient({ name: 'Arquivado', deletedAt: new Date() });
    const calendar = await page(await contextFor(owner), {});
    expect(calendar.clientOptions.map((option) => option.name)).toEqual(['Ágape', 'beta', 'Zeta']);
  });

  it('?cliente= alheio → 403; inexistente → 404; malformado → visão agregada (POSTS-164)', async () => {
    const { ctx, gestor } = await gestorOf();
    const foreign = await createClient();
    expect(await rejection(page(ctx, { cliente: foreign.ulid }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(page(ctx, { cliente: '01J0000000000000000000000Z' }))).toBeInstanceOf(
      NotFoundError,
    );
    await attachUserToClient(gestor, await createClient({ name: 'Bonsai Studio' }));
    expect((await page(await contextFor(gestor), { cliente: 'abc\u0000' })).client).toBeNull();
  });

  it('usuário sem cliente vinculado não vê nada; o usuário do portal não abre (POSTS-149)', async () => {
    const lonely = await createUser({ role: RoleName.Criador });
    const calendar = await page(await contextFor(lonely), {});
    expect(calendar.clientOptions).toEqual([]);
    expect(calendar.posts).toEqual([]);
    expect(calendar.hrefs.newPost).toBeNull();

    const roleless = await createUser({});
    expect(await rejection(page(await contextFor(roleless), {}))).toBeInstanceOf(ForbiddenError);
  });

  it('cada post no dia e na hora do fuso do seu cliente, também na visão agregada (divergência de POSTS-232)', async () => {
    const { client, gestor } = await gestorOf();
    const tokyo = await createClient({ name: 'Tóquio', timezone: 'Asia/Tokyo' });
    await attachUserToClient(gestor, tokyo);
    const ctx = await contextFor(gestor);
    // 10/06 20:00 UTC = 10/06 17:00 em Brasília e 11/06 05:00 em Tóquio.
    const sp = await createPost({ clientId: client.id, scheduledAt: at('2026-06-10T20:00:00Z') });
    const jp = await createPost({ clientId: tokyo.id, scheduledAt: at('2026-06-10T20:00:00Z') });
    // 31/05 16:00 UTC = 01/06 01:00 em Tóquio: entra no mês de junho (semana de 01/06).
    const jpEdge = await createPost({
      clientId: tokyo.id,
      scheduledAt: at('2026-05-31T16:00:00Z'),
    });

    const calendar = await page(
      ctx,
      { anchor: '2026-06-01', view: 'semana' },
      at('2026-06-01T02:00:00Z'),
    );
    const byUlid = new Map(calendar.posts.map((item) => [item.ulid, item]));
    // Na semana de 01/06 só entra o post que cai em 01/06 no fuso de Tóquio.
    expect(calendar.posts.map((item) => item.ulid)).toEqual([jpEdge.ulid]);
    expect(byUlid.get(jpEdge.ulid)).toMatchObject({
      dayKey: '2026-06-01',
      timeLabel: '01:00',
      timeZoneLabel: 'Asia/Tokyo',
    });
    // "Hoje" pelo fuso da agência (Brasília): 01/06 02:00 UTC ainda é 31/05.
    expect(calendar.todayKey).toBe('2026-05-31');

    const month = await page(ctx, { anchor: '2026-06-01' });
    const monthByUlid = new Map(month.posts.map((item) => [item.ulid, item]));
    expect(monthByUlid.get(jp.ulid)).toMatchObject({ dayKey: '2026-06-11', timeLabel: '05:00' });
    expect(monthByUlid.get(sp.ulid)).toMatchObject({ dayKey: '2026-06-10', timeLabel: '17:00' });
  });
});

describe('cartões: texto, conta, situação e miniatura (POSTS-191, POSTS-193, MIDIA-369)', () => {
  it('chip em 22 e lista em 60 (legenda ou tipo), "conta a definir", miniatura e o que fazer sem ela', async () => {
    const { client, ctx } = await gestorOf();
    const account = await createSocialAccount({ clientId: client.id, username: 'acmecafe' });
    const ready = await createMediaAsset({
      clientId: client.id,
      localThumbPath: 'clients/1/derivados/a-thumb.webp',
    });
    const pending = await createMediaAsset({
      clientId: client.id,
      kind: 'video',
      processingStatus: 'pending',
    });
    const removed = await createMediaAsset({ clientId: client.id, deletedAt: new Date() });
    const long = await createPost({
      clientId: client.id,
      socialAccountId: account.id,
      caption:
        'Chegou a nova linha. Deslize para ver tudo, são muitas novidades para você conhecer.',
      scheduledAt: at('2026-04-10T21:00:00Z'),
      state: 'approved',
    });
    await attachMediaToPost(long, removed);
    await attachMediaToPost(long, ready);
    const reel = await createPost({
      clientId: client.id,
      type: PostType.Reel,
      caption: null,
      scheduledAt: at('2026-04-11T21:00:00Z'),
    });
    await attachMediaToPost(reel, pending);

    const calendar = await page(ctx, { cliente: client.ulid, anchor: '2026-04-01' });
    const byUlid = new Map(calendar.posts.map((item) => [item.ulid, item]));
    expect(byUlid.get(long.ulid)).toMatchObject({
      chipText: 'Chegou a nova linha. D...',
      listText: 'Chegou a nova linha. Deslize para ver tudo, são muitas novid...',
      accountLabel: '@acmecafe',
      statusLabel: 'Aprovado',
      typeLabel: 'Imagem no feed',
      movable: true,
      mediaCount: 1,
      thumb: { url: MEDIA_ROUTES.file(ready.ulid, 'miniatura') },
      href: `/painel/posts/${long.ulid}`,
    });
    expect(byUlid.get(reel.ulid)).toMatchObject({
      chipText: 'Reel',
      accountLabel: 'conta a definir',
      thumb: { url: null, processingStatus: 'pending', isVideo: true },
    });
  });

  it('só quem reagenda arrasta: publicando/publicado não se movem; o criador não arrasta (POSTS-099)', async () => {
    const { client, ctx } = await gestorOf();
    const draft = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-04-10T21:00:00Z'),
    });
    const published = await createPost({
      clientId: client.id,
      state: 'published',
      scheduledAt: at('2026-04-11T21:00:00Z'),
    });
    const publishing = await createPost({
      clientId: client.id,
      status: PostStatus.Publishing,
      scheduledAt: at('2026-04-12T21:00:00Z'),
    });
    const movable = async (context: RequestContext) =>
      Object.fromEntries(
        (await page(context, { cliente: client.ulid, anchor: '2026-04-01' })).posts.map((item) => [
          item.ulid,
          item.movable,
        ]),
      );
    expect(await movable(ctx)).toEqual({
      [draft.ulid]: true,
      [published.ulid]: false,
      [publishing.ulid]: false,
    });
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    expect(Object.values(await movable(await contextFor(criador)))).toEqual([false, false, false]);
  });
});

describe('navegação e links (POSTS-090, POSTS-092, TELAS-133)', () => {
  it('setas, "Hoje", abas e o que o seletor de cliente e os filtros mantêm', async () => {
    const { client, ctx } = await gestorOf();
    const base = `/painel/calendario?cliente=${client.ulid}`;

    const list = await page(ctx, {
      cliente: client.ulid,
      view: 'lista',
      anchor: '2026-01-31',
      type: 'reel',
    });
    expect(list.periodLabel).toBe('Janeiro de 2026');
    // A Lista não pula fevereiro (divergência de POSTS-235).
    expect(list.hrefs.next).toBe(`${base}&view=lista&anchor=2026-02-28&type=reel`);
    expect(list.hrefs.previous).toBe(`${base}&view=lista&anchor=2025-12-31&type=reel`);
    expect(list.hrefs.today).toBe(`${base}&view=lista&type=reel`);
    expect(list.hrefs.views).toEqual({
      mes: `${base}&anchor=2026-01-31&type=reel`,
      semana: `${base}&view=semana&anchor=2026-01-31&type=reel`,
      lista: `${base}&view=lista&anchor=2026-01-31&type=reel`,
      grade: `${base}&view=grade&anchor=2026-01-31&type=reel`,
    });
    expect(list.clientSelectorKeep).toEqual({ view: 'lista', anchor: '2026-01-31', type: 'reel' });
    expect(list.filterKeep).toEqual({ cliente: client.ulid, view: 'lista', anchor: '2026-01-31' });
    expect(list.hrefs.newPost).toBe(`/painel/posts/novo?cliente=${client.ulid}`);

    const week = await page(ctx, { cliente: client.ulid, view: 'semana', anchor: '2026-03-04' });
    expect(week.periodLabel).toBe('02 mar – 08 mar 2026');
    expect(week.days.map((day) => day.key)).toEqual([
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
    ]);
    expect(week.days.some((day) => day.outsideMonth)).toBe(false);
    expect(week.hrefs.next).toBe(`${base}&view=semana&anchor=2026-03-11`);

    // Visão e âncora inválidas viram Mês e hoje (divergência de TELAS-133 e POSTS-315).
    const invalid = await page(ctx, { cliente: client.ulid, view: 'dia', anchor: 'next monday' });
    expect(invalid.query.view).toBe('mes');
    expect(invalid.periodLabel).toBe('Abril de 2026');
    expect(invalid.anchor).toEqual({ year: 2026, month: 4, day: 1 });
  });
});

describe('mover para o dia (arrastar ou menu "Reagendar", POSTS-097, POSTS-098)', () => {
  it('preserva a hora local: 10/04 18:00 solto em 17/04 → 17/04 18:00 (21:00 UTC) (POSTS-277, TELAS-296)', async () => {
    const { client, ctx } = await gestorOf();
    const post = await createPost({
      clientId: client.id,
      caption: 'Bastidores de quem faz acontecer.',
      scheduledAt: at('2026-04-10T21:00:00Z'),
    });
    const result = await movePostToDay(ctx, { postUlid: post.ulid, day: '2026-04-17' }, NOW);
    expect(result.changed).toBe(true);
    expect(result.timeZone).toBe('America/Sao_Paulo');
    const saved = await reload(post);
    expect(saved.scheduledAt?.toISOString()).toBe('2026-04-17T21:00:00.000Z');
    expect(saved.currentVersion).toBe(2);
    expect((await versions(post)).at(-1)?.summary).toBe(
      'Reagendado de 10/04/2026 18:00 para 17/04/2026 18:00',
    );

    // A tela mostra o post no dia novo.
    const calendar = await page(ctx, { cliente: client.ulid, anchor: '2026-04-01' });
    expect(calendar.posts.find((item) => item.ulid === post.ulid)?.dayKey).toBe('2026-04-17');
  });

  it('mesmo dia: nada muda nem gera versão (POSTS-231), mesmo com segundos vindos do Laravel (POSTS-339)', async () => {
    const { client, ctx } = await gestorOf();
    const post = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-04-10T21:00:42.500Z'),
    });
    const result = await movePostToDay(ctx, { postUlid: post.ulid, day: '2026-04-10' }, NOW);
    expect(result.changed).toBe(false);
    const saved = await reload(post);
    expect(saved.scheduledAt?.toISOString()).toBe('2026-04-10T21:00:42.500Z');
    expect(saved.currentVersion).toBe(1);
  });

  it('horário de verão (Nova York): a hora local fica; o horário que não existe avança pelo salto', async () => {
    const { client, ctx } = await gestorOf('America/New_York');
    const morning = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-03-07T15:00:00Z'), // 10:00 EST
    });
    await movePostToDay(ctx, { postUlid: morning.ulid, day: '2026-03-08' }, NOW);
    expect((await reload(morning)).scheduledAt?.toISOString()).toBe('2026-03-08T14:00:00.000Z');

    const night = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-03-01T07:30:00Z'), // 02:30 EST
    });
    await movePostToDay(ctx, { postUlid: night.ulid, day: '2026-03-08' }, NOW);
    const saved = await reload(night);
    expect(saved.scheduledAt?.toISOString()).toBe('2026-03-08T07:30:00.000Z');
    expect((await versions(night)).at(-1)?.summary).toBe(
      'Reagendado de 01/03/2026 02:30 para 08/03/2026 03:30',
    );

    // Segunda ocorrência de 01:30 (01/11 06:30 UTC = 01:30 EST) solta no mesmo dia: fica.
    const repeated = await createPost({
      clientId: client.id,
      scheduledAt: at('2026-11-01T06:30:00Z'),
    });
    const same = await movePostToDay(ctx, { postUlid: repeated.ulid, day: '2026-11-01' }, NOW);
    expect(same.changed).toBe(false);
    expect((await reload(repeated)).scheduledAt?.toISOString()).toBe('2026-11-01T06:30:00.000Z');
  });

  it('visão agregada: o dia e a hora no fuso do cliente do post (Tóquio)', async () => {
    const { gestor } = await gestorOf();
    const tokyo = await createClient({ name: 'Tóquio', timezone: 'Asia/Tokyo' });
    await attachUserToClient(gestor, tokyo);
    const ctx = await contextFor(gestor);
    // 11/06 05:00 em Tóquio (10/06 20:00 UTC).
    const post = await createPost({ clientId: tokyo.id, scheduledAt: at('2026-06-10T20:00:00Z') });
    const result = await movePostToDay(ctx, { postUlid: post.ulid, day: '2026-06-15' }, NOW);
    expect(result.timeZone).toBe('Asia/Tokyo');
    expect((await reload(post)).scheduledAt?.toISOString()).toBe('2026-06-14T20:00:00.000Z');
  });

  it('publicado e publicando não se movem: a frase do Laravel, sem mudar a data (POSTS-278, TELAS-297)', async () => {
    const { client, ctx } = await gestorOf();
    const published = await createPost({
      clientId: client.id,
      state: 'published',
      scheduledAt: at('2026-04-10T21:00:00Z'),
    });
    const error = await rejection(
      movePostToDay(ctx, { postUlid: published.ulid, day: '2026-04-17' }, NOW),
    );
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).status).toBe(409);
    expect((error as Error).message).toBe('Um post publicado não pode ser reagendado.');
    expect((await reload(published)).scheduledAt?.toISOString()).toBe('2026-04-10T21:00:00.000Z');

    const publishing = await createPost({
      clientId: client.id,
      status: PostStatus.Publishing,
      scheduledAt: at('2026-04-10T21:00:00Z'),
    });
    expect(
      (
        (await rejection(
          movePostToDay(ctx, { postUlid: publishing.ulid, day: '2026-04-17' }, NOW),
        )) as Error
      ).message,
    ).toBe('Um post publicando não pode ser reagendado.');
  });

  it('cliente alheio → 403; criador (sem posts.schedule) → 403; inexistente, malformado ou excluído → 404 (POSTS-162, TELAS-101)', async () => {
    const { client, ctx } = await gestorOf();
    const foreign = await createPost({ scheduledAt: at('2026-04-10T21:00:00Z') });
    expect(
      await rejection(movePostToDay(ctx, { postUlid: foreign.ulid, day: '2026-04-17' }, NOW)),
    ).toBeInstanceOf(ForbiddenError);

    const own = await createPost({ clientId: client.id, scheduledAt: at('2026-04-10T21:00:00Z') });
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    expect(
      await rejection(
        movePostToDay(await contextFor(criador), { postUlid: own.ulid, day: '2026-04-17' }, NOW),
      ),
    ).toBeInstanceOf(ForbiddenError);
    expect((await reload(own)).currentVersion).toBe(1);

    for (const postUlid of ['01J0000000000000000000000Z', 'abc', 'abc\u0000']) {
      expect(
        await rejection(movePostToDay(ctx, { postUlid, day: '2026-04-17' }, NOW)),
        postUlid,
      ).toBeInstanceOf(NotFoundError);
    }
    const removed = await createPost({ clientId: client.id, deletedAt: new Date() });
    expect(
      await rejection(movePostToDay(ctx, { postUlid: removed.ulid, day: '2026-04-17' }, NOW)),
    ).toBeInstanceOf(NotFoundError);
  });

  it('post de cliente arquivado → 404 também para quem vê todos os clientes, sem mudar nada (o calendário não o mostra)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const archived = await createClient({ name: 'Arquivado', deletedAt: new Date() });
    const post = await createPost({
      clientId: archived.id,
      scheduledAt: at('2026-04-10T21:00:00Z'),
    });
    // A tela não o mostra (nem o seletor)...
    const calendar = await page(ctx, { anchor: '2026-04-01' });
    expect(calendar.posts.some((item) => item.ulid === post.ulid)).toBe(false);
    // ...e o ULID enviado à mão também não o move.
    const error = await rejection(
      movePostToDay(ctx, { postUlid: post.ulid, day: '2026-04-17' }, NOW),
    );
    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as Error).message).toBe(
      'O cliente deste post foi arquivado, e os posts dele não mudam mais de data. Atualize a página para ver o calendário atual.',
    );
    const saved = await reload(post);
    expect(saved.scheduledAt?.toISOString()).toBe('2026-04-10T21:00:00.000Z');
    expect(saved.currentVersion).toBe(1);
    expect(await versions(post)).toHaveLength(0);
  });

  it('dia inválido (31/02, texto, NUL, fora da faixa): mensagem no campo, nunca erro de banco', async () => {
    const { client, ctx } = await gestorOf();
    const post = await createPost({ clientId: client.id, scheduledAt: at('2026-04-10T21:00:00Z') });
    for (const day of ['2026-02-31', 'amanhã', '2026-04-17\u0000', '9999-12-31', 42, null]) {
      const error = await rejection(movePostToDay(ctx, { postUlid: post.ulid, day }, NOW));
      expect(error, String(day)).toBeInstanceOf(ValidationError);
      expect((error as Error).message).toBe(CALENDAR_MESSAGES.invalidDay);
    }
    expect((await reload(post)).currentVersion).toBe(1);
  });

  it('dia no passado é aceito (POSTS-230); "Falhou" reagendado volta para "Agendado" (POSTS-340)', async () => {
    const { client, ctx } = await gestorOf();
    const failed = await createPost({
      clientId: client.id,
      state: 'failed',
      approvalStatus: ApprovalStatus.NotRequired,
      scheduledAt: at('2026-03-30T21:00:00Z'),
    });
    await movePostToDay(ctx, { postUlid: failed.ulid, day: '2026-03-25' }, NOW);
    const saved = await reload(failed);
    expect(saved.scheduledAt?.toISOString()).toBe('2026-03-25T21:00:00.000Z');
    expect(saved.status).toBe(PostStatus.Scheduled);
    expect(saved.publishAttempts).toBe(0);
    expect(saved.lastError).toBeNull();
  });
});

describe('Server Action do calendário (moverPostParaDia)', () => {
  // A Server Action lê o relógio (`new Date()`): só o `Date` fica parado em NOW, para nada
  // depender da data do dia (nem do horário de verão do fuso, se ele voltar).
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function signIn(userId: number) {
    resetFakeRequest();
    const { token } = await createSession(userId, {});
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
  }

  it('sucesso com o texto do Laravel e a tela atualizada; recusa como erro (divergência de TELAS-221)', async () => {
    const { client, gestor } = await gestorOf();
    await signIn(gestor.id);
    const post = await createPost({
      clientId: client.id,
      caption: 'Chegou a nova linha. Deslize para ver tudo.',
      scheduledAt: at('2026-05-01T21:00:00Z'),
    });
    const targetKey = '2026-05-03';

    const ok = await moverPostParaDia(post.ulid, targetKey);
    expect(ok).toMatchObject({
      ok: true,
      message: '“Chegou a nova linha. Deslize p...” foi para 03/05/2026 18:00.',
      data: { ulid: post.ulid, dayKey: targetKey, dateTimeLabel: '03/05/2026 18:00' },
    });
    expect((await reload(post)).scheduledAt?.toISOString()).toBe('2026-05-03T21:00:00.000Z');
    expect(refresh).toHaveBeenCalledTimes(1);

    const published = await createPost({ clientId: client.id, state: 'published' });
    const refused = await moverPostParaDia(published.ulid, targetKey);
    expect(refused).toMatchObject({
      ok: false,
      status: 409,
      message: 'Um post publicado não pode ser reagendado.',
    });
    expect(refresh).toHaveBeenCalledTimes(2);

    // Entrada estranha (o navegador manda o que quiser): mensagem, sem atualizar a tela.
    const weird = await moverPostParaDia(post.ulid, { toString: () => 'x' } as unknown as string);
    expect(weird).toMatchObject({ ok: false, status: 422, message: CALENDAR_MESSAGES.invalidDay });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('soltar no mesmo dia: o retorno "… foi para …" sem versão nova (POSTS-231)', async () => {
    const { client, gestor } = await gestorOf();
    await signIn(gestor.id);
    const post = await createPost({
      clientId: client.id,
      caption: 'Mesmo dia',
      scheduledAt: at('2026-04-10T21:00:00Z'),
    });
    const result = await moverPostParaDia(post.ulid, '2026-04-10');
    expect(result).toMatchObject({
      ok: true,
      message: '“Mesmo dia” foi para 10/04/2026 18:00.',
      data: { dayKey: '2026-04-10' },
    });
    expect((await reload(post)).currentVersion).toBe(1);
    expect(await versions(post)).toHaveLength(0);
  });

  it('criador recebe a recusa de permissão sem mudar nada', async () => {
    const { client } = await gestorOf();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    await signIn(criador.id);
    const post = await createPost({ clientId: client.id });
    const result = await moverPostParaDia(post.ulid, '2026-04-17');
    expect(result).toMatchObject({ ok: false, status: 403 });
    expect((await reload(post)).currentVersion).toBe(1);
    expect(refresh).not.toHaveBeenCalled();
  });
});
