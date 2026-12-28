import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mudarSituacaoBriefing } from '@/app/_actions/briefs';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { briefs, campaigns, clients } from '@/server/db/schema';
import { ForbiddenError, NotFoundError, type ValidationError } from '@/server/lib/errors';
import { changeBriefStatus, createBrief } from '@/server/modules/briefs/actions/save-brief';
import { getBriefsPage, getNewBriefPage } from '@/server/modules/briefs/queries';
import { createCampaign, updateCampaign } from '@/server/modules/campaigns/actions/save-campaign';
import { createCampaignAction } from '@/server/modules/campaigns/form-actions';
import {
  getCampaignsPage,
  getEditCampaignPage,
  getNewCampaignPage,
} from '@/server/modules/campaigns/queries';
import { BriefStatus, RoleName } from '@/shared/enums';
import { BRIEF_MESSAGES } from '@/shared/rules/briefs';
import { CAMPAIGN_MESSAGES } from '@/shared/rules/campaigns';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createCampaign as createCampaignRow,
  createClient,
  createPost,
  createUser,
} from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh,
}));

/**
 * Campanhas e briefings (telas do webapp; no Laravel havia só o
 * `SaveCampaign` sem chamador e, para briefings, só tabela, model e policy,
 * POSTS-110 a POSTS-117): casos de uso contra o banco real, a policy de cada
 * papel (POSTS-155, POSTS-156, POSTS-159), o 403 por ULID de outro cliente e
 * as listas pelo escopo de tenant.
 */

const NOW = new Date('2026-03-15T12:00:00Z');
const at = (iso: string) => new Date(iso);

async function gestorOf(name = 'Acme Café') {
  const client = await createClient({ name, timezone: 'America/Sao_Paulo' });
  const gestor = await createUser({
    role: RoleName.Gestor,
    clients: [client],
    name: 'Gabriel Gestor',
  });
  return { client, gestor, ctx: await contextFor(gestor) };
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
  await resetRedis();
  refresh.mockClear();
});

describe('campanhas: criar e editar (SaveCampaign, POSTS-112)', () => {
  it('cria com datas no fuso do cliente (00:00 e 23:59), cor em maiúsculas e quem criou', async () => {
    const { client, gestor, ctx } = await gestorOf();
    const { campaign, clientUlid } = await createCampaign(ctx, {
      clientUlid: client.ulid,
      name: ' Lançamento de inverno ',
      objective: 'Vender a linha nova',
      startsOn: '2026-06-01',
      endsOn: '2026-06-30',
      color: '#0f766e',
    });
    expect(clientUlid).toBe(client.ulid);
    expect(campaign).toMatchObject({
      clientId: client.id,
      name: 'Lançamento de inverno',
      objective: 'Vender a linha nova',
      color: '#0F766E',
      createdBy: gestor.id,
    });
    expect(campaign.startsAt?.toISOString()).toBe('2026-06-01T03:00:00.000Z');
    expect(campaign.endsAt?.toISOString()).toBe('2026-07-01T02:59:00.000Z');
  });

  it('sem datas nem cor: nulos e #6366F1; fim antes do início → erro no campo', async () => {
    const { client, ctx } = await gestorOf();
    const { campaign } = await createCampaign(ctx, { clientUlid: client.ulid, name: 'Sempre' });
    expect(campaign).toMatchObject({
      startsAt: null,
      endsAt: null,
      color: '#6366F1',
      objective: null,
    });
    const error = await rejection(
      createCampaign(ctx, {
        clientUlid: client.ulid,
        name: 'x',
        startsOn: '2026-06-10',
        endsOn: '2026-06-01',
      }),
    );
    expect((error as ValidationError).fieldErrors.endsOn).toEqual([
      CAMPAIGN_MESSAGES.endBeforeStart,
    ]);
  });

  it('criador e aprovador do cliente não criam (campaigns.manage: owner, admin e gestor) → 403', async () => {
    const { client } = await gestorOf();
    for (const role of [RoleName.Criador, RoleName.ClientAdmin]) {
      const user = await createUser({ role, clients: [client] });
      expect(
        await rejection(
          createCampaign(await contextFor(user), { clientUlid: client.ulid, name: 'x' }),
        ),
      ).toBeInstanceOf(ForbiddenError);
    }
  });

  it('cliente alheio → 403; malformado, inexistente, arquivado ou vazio → erro no campo', async () => {
    const { ctx } = await gestorOf();
    const outro = await createClient();
    expect(
      await rejection(createCampaign(ctx, { clientUlid: outro.ulid, name: 'x' })),
    ).toBeInstanceOf(ForbiddenError);
    const archived = await createClient({ deletedAt: at('2026-01-01T00:00:00Z') });
    for (const clientUlid of ['', 'abc\u0000', '01JZZZZZZZZZZZZZZZZZZZZZZZ', archived.ulid]) {
      const error = await rejection(createCampaign(ctx, { clientUlid, name: 'x' }));
      expect((error as ValidationError).fieldErrors.clientUlid).toEqual([CAMPAIGN_MESSAGES.client]);
    }
  });

  it('editar: campo vazio limpa, o cliente não muda; alheia → 403; excluída ou de cliente arquivado → 404', async () => {
    const { client, ctx } = await gestorOf();
    const own = await createCampaignRow({ clientId: client.id, name: 'Antiga', color: '#111111' });
    const outro = await createClient();
    const { campaign, clientUlid } = await updateCampaign(ctx, own.ulid, {
      clientUlid: outro.ulid,
      name: 'Nova',
      objective: '',
      startsOn: '',
      endsOn: '2026-12-24',
      color: '',
    });
    expect(clientUlid).toBe(client.ulid);
    expect(campaign).toMatchObject({
      clientId: client.id,
      name: 'Nova',
      objective: null,
      startsAt: null,
      color: '#6366F1',
    });
    expect(campaign.endsAt?.toISOString()).toBe('2026-12-25T02:59:00.000Z');

    const alheia = await createCampaignRow({ clientId: outro.id });
    expect(await rejection(updateCampaign(ctx, alheia.ulid, { name: 'x' }))).toBeInstanceOf(
      ForbiddenError,
    );
    // Antes de validar a entrada: quem não pode editar recebe 403, não a lista de erros.
    expect(await rejection(updateCampaign(ctx, alheia.ulid, { name: '' }))).toBeInstanceOf(
      ForbiddenError,
    );
    const deleted = await createCampaignRow({ clientId: client.id, deletedAt: NOW });
    expect(await rejection(updateCampaign(ctx, deleted.ulid, { name: 'x' }))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await rejection(updateCampaign(ctx, 'nada', { name: 'x' }))).toBeInstanceOf(
      NotFoundError,
    );
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, client.id));
    expect(await rejection(updateCampaign(owner, own.ulid, { name: 'x' }))).toBeInstanceOf(
      NotFoundError,
    );
  });

  it('Server Action: volta para a lista do cliente com o aviso', async () => {
    const { client, gestor } = await gestorOf();
    resetFakeRequest();
    const { token } = await createSession(gestor.id, {});
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
    const data = new FormData();
    data.set('clientUlid', client.ulid);
    data.set('name', 'Dia das Mães');
    expect(await createCampaignAction(data)).toEqual({
      ok: true,
      redirectTo: `/painel/campanhas?cliente=${client.ulid}&aviso=campanha-criada`,
    });
    const empty = new FormData();
    empty.set('clientUlid', client.ulid);
    empty.set('name', '\u0000');
    expect(await createCampaignAction(empty)).toMatchObject({
      ok: false,
      errors: { name: [CAMPAIGN_MESSAGES.nameRequired] },
      values: { clientUlid: client.ulid, name: '\u0000' },
    });
  });
});

describe('campanhas: telas (lista, nova, editar)', () => {
  it('lista por início decrescente (sem data por último), situação, período, contagem de posts e links', async () => {
    const { client, ctx } = await gestorOf();
    const march = await createCampaignRow({
      clientId: client.id,
      name: 'Março',
      startsAt: at('2026-03-01T03:00:00Z'),
      endsAt: at('2026-04-01T02:59:00Z'),
    });
    await createCampaignRow({
      clientId: client.id,
      name: 'Abril',
      startsAt: at('2026-04-01T03:00:00Z'),
      endsAt: null,
    });
    await createCampaignRow({
      clientId: client.id,
      name: 'Sem data',
      startsAt: null,
      endsAt: null,
    });
    await createCampaignRow({ clientId: client.id, name: 'Excluída', deletedAt: NOW });
    await createCampaignRow({ clientId: (await createClient()).id, name: 'Alheia' });
    await createPost({ clientId: client.id, campaignId: march.id });
    await createPost({ clientId: client.id, campaignId: march.id });
    await createPost({ clientId: client.id, campaignId: march.id, deletedAt: NOW });

    const page = await getCampaignsPage(ctx, {}, NOW);
    expect(page.client?.ulid).toBe(client.ulid);
    expect(page.campaigns.map((item) => item.name)).toEqual(['Abril', 'Março', 'Sem data']);
    expect(page.campaigns[1]).toMatchObject({
      phaseLabel: 'Em andamento',
      periodLabel: '01/03/2026 a 31/03/2026',
      postsLabel: '2 posts',
      calendarHref: `/painel/calendario?cliente=${client.ulid}&view=lista&anchor=2026-03-01&campaignId=${march.ulid}`,
      editHref: `/painel/campanhas/${march.ulid}/editar`,
    });
    expect(page.campaigns[0]).toMatchObject({
      phaseLabel: 'Programada',
      postsLabel: 'Nenhum post ainda',
    });
    expect(page.campaigns[2]).toMatchObject({
      phaseLabel: 'Sem período',
      periodLabel: 'Sem período definido',
    });
    expect(page.createHref).toBe(`/painel/campanhas/nova?cliente=${client.ulid}`);
  });

  it('o criador vê (posts.view) sem "Nova campanha" nem "Editar"; a nova e a edição dão 403', async () => {
    const { client } = await gestorOf();
    const own = await createCampaignRow({ clientId: client.id });
    const criador = await contextFor(
      await createUser({ role: RoleName.Criador, clients: [client] }),
    );
    const page = await getCampaignsPage(criador, {}, NOW);
    expect(page.campaigns).toHaveLength(1);
    expect(page.createHref).toBeNull();
    expect(page.campaigns[0]?.editHref).toBeNull();
    expect(await rejection(getNewCampaignPage(criador, {}))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(getEditCampaignPage(criador, own.ulid))).toBeInstanceOf(ForbiddenError);
  });

  it('edição: valores no fuso do cliente; alheia → 403; excluída → 404', async () => {
    const { client, ctx } = await gestorOf();
    const own = await createCampaignRow({
      clientId: client.id,
      name: 'Inverno',
      objective: null,
      startsAt: at('2026-06-01T03:00:00Z'),
      endsAt: at('2026-07-01T02:59:00Z'),
      color: '#0F766E',
    });
    expect(await getEditCampaignPage(ctx, own.ulid)).toMatchObject({
      client: { ulid: client.ulid, name: 'Acme Café' },
      timeZoneLabel: 'horário de Brasília',
      form: {
        name: 'Inverno',
        objective: '',
        startsOn: '2026-06-01',
        endsOn: '2026-06-30',
        color: '#0F766E',
      },
    });
    const alheia = await createCampaignRow({ clientId: (await createClient()).id });
    expect(await rejection(getEditCampaignPage(ctx, alheia.ulid))).toBeInstanceOf(ForbiddenError);
    const gone = await createCampaignRow({ clientId: client.id, deletedAt: NOW });
    expect(await rejection(getEditCampaignPage(ctx, gone.ulid))).toBeInstanceOf(NotFoundError);
  });

  it('nova: o cliente sugerido pelo ?cliente= (alheio → 403); visão agregada sem sugestão com mais de um', async () => {
    const { client, gestor, ctx } = await gestorOf();
    expect(await getNewCampaignPage(ctx, {})).toMatchObject({ selectedUlid: client.ulid });
    const second = await createClient({ name: 'Bonsai' });
    await getDb()
      .insert((await import('@/server/db/schema')).clientUser)
      .values({
        clientId: second.id,
        userId: gestor.id,
        role: RoleName.Gestor,
      });
    const both = await contextFor(gestor);
    expect((await getNewCampaignPage(both, {})).selectedUlid).toBeNull();
    expect((await getNewCampaignPage(both, { cliente: second.ulid })).selectedUlid).toBe(
      second.ulid,
    );
    const outro = await createClient();
    expect(await rejection(getNewCampaignPage(both, { cliente: outro.ulid }))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(await getDb().select().from(campaigns)).toHaveLength(0);
  });
});

describe('briefings: registrar e mudar a situação (POSTS-114 a POSTS-117, POSTS-156)', () => {
  it('registra como "Enviado", com quem registrou e quando; texto com quebras de linha', async () => {
    const { client, gestor, ctx } = await gestorOf();
    const { brief, clientUlid } = await createBrief(
      ctx,
      { clientUlid: client.ulid, title: ' Campanha de inverno ', body: 'Objetivo:\r\nvender mais' },
      NOW,
    );
    expect(clientUlid).toBe(client.ulid);
    expect(brief).toMatchObject({
      clientId: client.id,
      title: 'Campanha de inverno',
      body: 'Objetivo:\nvender mais',
      status: BriefStatus.Submitted,
      submittedBy: gestor.id,
    });
    expect(brief.submittedAt?.toISOString()).toBe(NOW.toISOString());
  });

  it('quem registra: briefs.create (owner, admin, gestor, aprovador do cliente); criador → 403', async () => {
    const { client } = await gestorOf();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    expect(
      await rejection(
        createBrief(await contextFor(criador), { clientUlid: client.ulid, title: 'x' }),
      ),
    ).toBeInstanceOf(ForbiddenError);
    // O aprovador do cliente tem briefs.create (usado pelo portal no bloco do portal).
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const { brief } = await createBrief(await contextFor(approver), {
      clientUlid: client.ulid,
      title: 'Pedido do cliente',
    });
    expect(brief.submittedBy).toBe(approver.id);
  });

  it('cliente alheio → 403; malformado ou arquivado → erro no campo; título vazio → mensagem', async () => {
    const { client, ctx } = await gestorOf();
    const outro = await createClient();
    expect(
      await rejection(createBrief(ctx, { clientUlid: outro.ulid, title: 'x' })),
    ).toBeInstanceOf(ForbiddenError);
    const archived = await createClient({ deletedAt: NOW });
    for (const clientUlid of ['x\u0000', archived.ulid]) {
      const error = await rejection(createBrief(ctx, { clientUlid, title: 'x' }));
      expect((error as ValidationError).fieldErrors.clientUlid).toEqual([BRIEF_MESSAGES.client]);
    }
    const empty = await rejection(createBrief(ctx, { clientUlid: client.ulid, title: ' \t ' }));
    expect((empty as ValidationError).fieldErrors.title).toEqual([BRIEF_MESSAGES.titleRequired]);
  });

  it('mudar a situação: briefs.manage no cliente; mesma situação não grava; Rascunho recusado', async () => {
    const { client, ctx } = await gestorOf();
    const { brief } = await createBrief(ctx, { clientUlid: client.ulid, title: 'Inverno' }, NOW);
    const moved = await changeBriefStatus(ctx, { briefUlid: brief.ulid, status: 'in_progress' });
    expect(moved).toMatchObject({ unchanged: false, brief: { status: 'in_progress' } });
    expect(
      (await changeBriefStatus(ctx, { briefUlid: brief.ulid, status: 'in_progress' })).unchanged,
    ).toBe(true);
    const draft = await rejection(
      changeBriefStatus(ctx, { briefUlid: brief.ulid, status: 'draft' }),
    );
    expect((draft as ValidationError).message).toBe(BRIEF_MESSAGES.status);

    const criador = await contextFor(
      await createUser({ role: RoleName.Criador, clients: [client] }),
    );
    expect(
      await rejection(changeBriefStatus(criador, { briefUlid: brief.ulid, status: 'done' })),
    ).toBeInstanceOf(ForbiddenError);
    const outro = await createClient();
    const [alheio] = await getDb()
      .insert(briefs)
      .values({ clientId: outro.id, title: 'Alheio', status: BriefStatus.Submitted })
      .returning();
    expect(
      await rejection(changeBriefStatus(ctx, { briefUlid: alheio?.ulid ?? '', status: 'done' })),
    ).toBeInstanceOf(ForbiddenError);
    expect(
      await rejection(changeBriefStatus(ctx, { briefUlid: 'nada', status: 'done' })),
    ).toBeInstanceOf(NotFoundError);
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, client.id));
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const archivedError = await rejection(
      changeBriefStatus(owner, { briefUlid: brief.ulid, status: 'done' }),
    );
    expect((archivedError as NotFoundError).message).toBe(BRIEF_MESSAGES.clientArchived);
  });

  it('rascunho do cliente: a agência não o vê nem muda a situação dele pelo ULID (404, nada gravado)', async () => {
    const { client, ctx } = await gestorOf();
    const [draft] = await getDb()
      .insert(briefs)
      .values({ clientId: client.id, title: 'Rascunho do cliente', status: BriefStatus.Draft })
      .returning();
    if (draft === undefined) {
      throw new Error('rascunho não gravado');
    }
    const page = await getBriefsPage(ctx, { cliente: client.ulid, situacao: 'todos' });
    expect(JSON.stringify(page)).not.toContain(draft.ulid);
    for (const status of ['archived', 'submitted', 'done', 'in_progress']) {
      const error = await rejection(changeBriefStatus(ctx, { briefUlid: draft.ulid, status }));
      expect(error).toBeInstanceOf(NotFoundError);
      expect((error as NotFoundError).message).toBe(BRIEF_MESSAGES.draftOfClient);
    }
    // Quem vê todos os clientes (owner) também não mexe no rascunho.
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    expect(
      await rejection(changeBriefStatus(owner, { briefUlid: draft.ulid, status: 'archived' })),
    ).toBeInstanceOf(NotFoundError);
    // Rascunho de outro cliente continua 403 pela policy (não diz que existe).
    const outro = await createClient();
    const [alheio] = await getDb()
      .insert(briefs)
      .values({ clientId: outro.id, title: 'Rascunho alheio', status: BriefStatus.Draft })
      .returning();
    expect(
      await rejection(changeBriefStatus(ctx, { briefUlid: alheio?.ulid ?? '', status: 'done' })),
    ).toBeInstanceOf(ForbiddenError);
    const [stored] = await getDb().select().from(briefs).where(eq(briefs.id, draft.id));
    expect(stored?.status).toBe(BriefStatus.Draft);
  });

  it('Server Action: retorno em pt-BR e a tela atualizada; recusa sem atualizar', async () => {
    const { client, gestor, ctx } = await gestorOf();
    const { brief } = await createBrief(ctx, { clientUlid: client.ulid, title: 'Inverno' }, NOW);
    resetFakeRequest();
    const { token } = await createSession(gestor.id, {});
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
    expect(await mudarSituacaoBriefing(brief.ulid, 'done')).toEqual({
      ok: true,
      message: '“Inverno” agora está Atendido.',
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(await mudarSituacaoBriefing(brief.ulid, 'qualquer')).toMatchObject({
      ok: false,
      status: 422,
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe('briefings: lista', () => {
  it('abertos por padrão (Enviado e Em produção), mais recente primeiro; sem rascunho, alheio nem excluído', async () => {
    const { client, ctx } = await gestorOf();
    const insert = (values: Partial<typeof briefs.$inferInsert>) =>
      getDb()
        .insert(briefs)
        .values({ clientId: client.id, title: 'x', status: BriefStatus.Submitted, ...values });
    await insert({ title: 'Antigo', submittedAt: at('2026-03-01T12:00:00Z') });
    await insert({ title: 'Novo', submittedAt: at('2026-03-10T12:00:00Z'), status: 'in_progress' });
    await insert({ title: 'Rascunho do cliente', status: BriefStatus.Draft });
    await insert({ title: 'Atendido', status: BriefStatus.Done, submittedAt: NOW });
    await insert({ title: 'Arquivado', status: BriefStatus.Archived, submittedAt: NOW });
    await insert({ title: 'Excluído', deletedAt: NOW });
    await getDb()
      .insert(briefs)
      .values({
        clientId: (await createClient()).id,
        title: 'Alheio',
        status: BriefStatus.Submitted,
      });

    const page = await getBriefsPage(ctx, {});
    expect(page.filter).toBe('abertos');
    expect(page.briefs.map((item) => item.title)).toEqual(['Novo', 'Antigo']);
    expect(page.briefs[0]).toMatchObject({ statusLabel: 'Em produção', canChangeStatus: true });
    expect(page.briefs[1]?.submittedLabel).toBe('Enviado em 01/03/2026 09:00');
    expect(
      (await getBriefsPage(ctx, { situacao: 'atendidos' })).briefs.map((b) => b.title),
    ).toEqual(['Atendido']);
    // Mesmo envio: o id desempata (o mais novo primeiro).
    expect((await getBriefsPage(ctx, { situacao: 'todos' })).briefs.map((b) => b.title)).toEqual([
      'Arquivado',
      'Atendido',
      'Novo',
      'Antigo',
    ]);
    expect(page.statusOptions.map((option) => option.label)).toEqual([
      'Enviado',
      'Em produção',
      'Atendido',
      'Arquivado',
    ]);
    expect(page.filters.find((filter) => filter.current)?.label).toBe('Abertos');
    expect(page.createHref).toBe(`/painel/briefings/novo?cliente=${client.ulid}`);
  });

  it('com quem registrou; o criador vê (briefs.view) sem registrar nem mudar a situação', async () => {
    const { client, ctx } = await gestorOf();
    await createBrief(ctx, { clientUlid: client.ulid, title: 'Inverno' }, NOW);
    const criador = await contextFor(
      await createUser({ role: RoleName.Criador, clients: [client] }),
    );
    const page = await getBriefsPage(criador, {});
    expect(page.briefs[0]).toMatchObject({
      submittedLabel: 'Enviado por Gabriel Gestor em 15/03/2026 09:00',
      canChangeStatus: false,
    });
    expect(page.createHref).toBeNull();
    expect(await rejection(getNewBriefPage(criador, {}))).toBeInstanceOf(ForbiddenError);
  });
});
