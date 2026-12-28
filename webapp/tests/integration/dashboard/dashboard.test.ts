import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { clients, posts } from '@/server/db/schema';
import { getAgencyDashboard } from '@/server/modules/dashboard/queries';
import { ClientStatus, ConnectionStatus, RoleName, TaskStatus } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createApproval,
  createClient,
  createPost,
  createSocialAccount,
  createTask,
  createUser,
} from '../../helpers/factories';

/**
 * Painel inicial da agência (passo D3; `Agency\DashboardController` do
 * Laravel): escopo de tenant em todas as consultas, os indicadores contando
 * tudo, o pedido da versão atual, as ordens com data nula, os cortes de texto
 * e o mês no fuso de cada cliente. `now` é sempre injetado (nada depende da
 * data do dia).
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

async function agencyWith(role: RoleName, linked: Array<{ id: number }> = []) {
  const user = await createUser({ role, clients: linked });
  return { user, ctx: await contextFor(user) };
}

describe('painel inicial da agência (TELAS-112 a TELAS-117, CLIENTES-082 a CLIENTES-088)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('escopo: gestor vê só os clientes vinculados; owner vê todos; arquivado e excluído ficam fora (CLIENTES-082, CLIENTES-129)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const archived = await createClient({ name: 'Arquivado', deletedAt: new Date() });
    await createPost({ clientId: acme.id, state: 'awaitingClient', caption: 'Acme aguardando' });
    await createPost({
      clientId: bonsai.id,
      state: 'awaitingClient',
      caption: 'Bonsai aguardando',
    });
    await createPost({ clientId: archived.id, state: 'awaitingClient', caption: 'Arquivado' });
    await createPost({
      clientId: acme.id,
      state: 'awaitingClient',
      caption: 'Excluído',
      deletedAt: new Date(),
    });
    await createPost({ clientId: bonsai.id, state: 'failed', caption: 'Falha Bonsai' });

    const gestor = await agencyWith(RoleName.Gestor, [acme]);
    const page = await getAgencyDashboard(gestor.ctx, NOW);
    expect(page.hasClients).toBe(true);
    expect(page.stuck.map((row) => row.caption)).toEqual(['Acme aguardando']);
    expect(page.stats.map((stat) => [stat.label, stat.value])).toEqual([
      ['Aguardando cliente', 1],
      ['Vence em 24h', 0],
      ['Publicações com falha', 0],
      ['Tokens expirando', 0],
    ]);
    expect(page.failed).toEqual([]);
    expect(page.volume.map((row) => row.clientName)).toEqual(['Acme Café']);

    const owner = await agencyWith(RoleName.Owner);
    const all = await getAgencyDashboard(owner.ctx, NOW);
    expect(all.stuck.map((row) => row.caption).sort()).toEqual([
      'Acme aguardando',
      'Bonsai aguardando',
    ]);
    expect(all.stats[2]).toMatchObject({ label: 'Publicações com falha', value: 1, tone: 'alert' });
    expect(all.volume.map((row) => row.clientName)).toEqual(['Acme Café', 'Bonsai Studio']);
  });

  it('indicadores contam tudo e as listas mostram 8 (no Laravel contavam a lista cortada, TELAS-222, CLIENTES-181)', async () => {
    const client = await createClient({ name: 'Volume' });
    for (let i = 0; i < 10; i += 1) {
      const post = await createPost({ clientId: client.id, state: 'awaitingClient' });
      await createApproval({ post, dueAt: at(1 + i) });
      await createPost({ clientId: client.id, state: 'failed' });
      await createSocialAccount({ clientId: client.id, tokenExpiresAt: at(24 * (i % 7)) });
    }
    const { ctx } = await agencyWith(RoleName.Owner);
    const page = await getAgencyDashboard(ctx, NOW);
    expect(page.stats.map((stat) => stat.value)).toEqual([10, 10, 10, 10]);
    expect(page.stuck).toHaveLength(8);
    expect(page.failed).toHaveLength(8);
    expect(page.expiringAccounts).toHaveLength(8);
    // "Aguardando cliente" e "Vence em 24h" levam à fila (no Laravel não eram links, APROVACAO-316).
    expect(page.stats[0]?.href).toBe('/painel/aprovacoes');
    expect(page.stats[1]?.href).toBe('/painel/aprovacoes');
    expect(page.stats[2]?.href).toBeNull();
  });

  it('Travado com o cliente: sem data primeiro, conta e data no fuso do cliente, prazo só da versão atual (TELAS-113, TELAS-397, CLIENTES-292, APROVACAO-192)', async () => {
    const client = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
    const account = await createSocialAccount({ clientId: client.id, username: 'acmecafe' });
    const deletedAccount = await createSocialAccount({
      clientId: client.id,
      username: 'antiga',
      deletedAt: new Date(),
    });
    const withDate = await createPost({
      clientId: client.id,
      state: 'awaitingClient',
      socialAccountId: account.id,
      scheduledAt: new Date('2026-03-12T21:30:00.000Z'),
      caption: `${'a'.repeat(70)}`,
    });
    await createApproval({ post: withDate, dueAt: at(20) });
    const noDate = await createPost({
      clientId: client.id,
      state: 'awaitingClient',
      socialAccountId: deletedAccount.id,
      scheduledAt: null,
      caption: '   ',
    });
    await createApproval({ post: noDate, dueAt: at(-2) });
    // Editado depois do pedido: o pedido da v1 continua pendente, mas não é o da versão atual.
    const edited = await createPost({
      clientId: client.id,
      state: 'awaitingClient',
      scheduledAt: new Date('2026-03-20T12:00:00.000Z'),
      currentVersion: 2,
      caption: 'Editado',
    });
    await createApproval({ post: { ...edited, currentVersion: 1 }, dueAt: at(5) });

    const { ctx } = await agencyWith(RoleName.Owner);
    const page = await getAgencyDashboard(ctx, NOW);
    expect(page.stuck.map((row) => row.ulid)).toEqual([noDate.ulid, withDate.ulid, edited.ulid]);
    const [first, second, third] = page.stuck;
    expect(first).toMatchObject({
      caption: 'Sem legenda',
      metaLine: 'Acme Café · sem conta · sem data',
      deadline: { text: 'prazo vencido em 10/03/2026 10:00', overdue: true },
      href: `/painel/posts/${noDate.ulid}`,
      statusLabel: 'Aguardando cliente',
    });
    expect(second).toMatchObject({
      caption: `${'a'.repeat(60)}...`,
      metaLine: 'Acme Café · @acmecafe · 12/03/2026 18:30',
      deadline: { text: 'responder até 11/03/2026 08:00', overdue: false },
    });
    expect(third?.deadline).toEqual({
      text: 'sem pedido aberto: reenvie o link pela fila de aprovação',
      overdue: false,
    });
    // Só o pedido da versão atual com prazo em 20 h conta em "Vence em 24h": o da versão antiga
    // (prazo em 5 h) e o vencido ficam fora.
    expect(page.stats[1]?.value).toBe(1);
    // "Aguardando cliente" conta os posts na situação, como no Laravel: os três, inclusive o
    // "Editado", que não tem pedido da versão atual (B-17; ARQUITETURA §23).
    expect(page.stats[0]).toMatchObject({ label: 'Aguardando cliente', value: 3 });
  });

  it('Travado com o cliente sem pedido aberto: o criador vinculado é mandado avisar um gestor; gestor e owner, reenviar (B-18)', async () => {
    const client = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
    await createPost({ clientId: client.id, state: 'awaitingClient', caption: 'Sem pedido' });
    const deadlineFor = async (role: RoleName) => {
      const { ctx } = await agencyWith(role, role === RoleName.Owner ? [] : [client]);
      return (await getAgencyDashboard(ctx, NOW)).stuck[0]?.deadline;
    };
    expect(await deadlineFor(RoleName.Criador)).toEqual({
      text: 'sem pedido aberto: avise um gestor para reenviar o link',
      overdue: false,
    });
    for (const role of [RoleName.Gestor, RoleName.Owner]) {
      expect(await deadlineFor(role), role).toEqual({
        text: 'sem pedido aberto: reenvie o link pela fila de aprovação',
        overdue: false,
      });
    }
  });

  it('Vence em 24h: pendente da versão atual com prazo entre agora e +24 h; vencido, depois de 24 h, decidido e de outro cliente ficam fora (CLIENTES-084)', async () => {
    const mine = await createClient();
    const other = await createClient();
    const make = async (clientId: number, dueAt: Date, status?: 'approved') => {
      const post = await createPost({ clientId, state: 'awaitingClient' });
      await createApproval({ post, dueAt, ...(status ? { status } : {}) });
    };
    await make(mine.id, at(1));
    await make(mine.id, at(24));
    await make(mine.id, at(-1));
    await make(mine.id, at(25));
    await make(mine.id, at(2), 'approved');
    await make(other.id, at(3));
    const { ctx } = await agencyWith(RoleName.Gestor, [mine]);
    const page = await getAgencyDashboard(ctx, NOW);
    expect(page.stats[1]).toMatchObject({ label: 'Vence em 24h', value: 2, tone: 'warn' });
  });

  it('Publicações com falha: mais recentes primeiro, erro em 90 ou "Erro não registrado" (TELAS-114, CLIENTES-085, CLIENTES-161)', async () => {
    const client = await createClient({ name: 'Acme Café' });
    const old = await createPost({
      clientId: client.id,
      state: 'failed',
      caption: 'Antiga',
      lastError: null,
    });
    const recent = await createPost({
      clientId: client.id,
      state: 'failed',
      caption: 'Recente',
      lastError: `Erro ${'x'.repeat(120)}`,
    });
    const db = getDb();
    await db
      .update(posts)
      .set({ updatedAt: new Date(NOW.getTime() - DAY) })
      .where(eq(posts.id, old.id));
    await db.update(posts).set({ updatedAt: NOW }).where(eq(posts.id, recent.id));
    const { ctx } = await agencyWith(RoleName.Owner);
    const page = await getAgencyDashboard(ctx, NOW);
    expect(page.failed).toEqual([
      {
        ulid: recent.ulid,
        href: `/painel/posts/${recent.ulid}`,
        caption: 'Recente',
        error: `Erro ${'x'.repeat(85)}...`,
      },
      {
        ulid: old.ulid,
        href: `/painel/posts/${old.ulid}`,
        caption: 'Antiga',
        error: 'Erro não registrado',
      },
    ]);
  });

  it('Contas que vão parar de publicar: até 7 dias, inclusive vencidas e de qualquer situação, "expira" no fuso do cliente (TELAS-115, CLIENTES-086, CLIENTES-162)', async () => {
    const client = await createClient({ name: 'Tóquio', timezone: 'Asia/Tokyo' });
    const expired = await createSocialAccount({
      clientId: client.id,
      username: null,
      displayName: 'Loja Centro',
      tokenExpiresAt: at(-48),
      connectionStatus: ConnectionStatus.Revoked,
    });
    const soon = await createSocialAccount({
      clientId: client.id,
      username: 'toquio',
      tokenExpiresAt: new Date('2026-03-16T16:00:00.000Z'),
    });
    await createSocialAccount({
      clientId: client.id,
      username: 'longe',
      tokenExpiresAt: at(24 * 8),
    });
    await createSocialAccount({ clientId: client.id, username: 'semtoken', tokenExpiresAt: null });
    await createSocialAccount({
      clientId: client.id,
      username: 'excluida',
      tokenExpiresAt: at(2),
      deletedAt: new Date(),
    });
    const { ctx } = await agencyWith(RoleName.Owner);
    const page = await getAgencyDashboard(ctx, NOW);
    expect(page.expiringAccounts).toEqual([
      {
        ulid: expired.ulid,
        handle: 'Loja Centro',
        clientName: 'Tóquio',
        expiryLabel: 'expira 09/03/2026',
      },
      {
        ulid: soon.ulid,
        handle: '@toquio',
        clientName: 'Tóquio',
        expiryLabel: 'expira 17/03/2026',
      },
    ]);
    expect(page.stats[3]).toMatchObject({ value: 2, tone: 'alert' });
  });

  it('Minhas tarefas: só as minhas e abertas, prazo crescente com as sem prazo por último, "atrasada" em texto e link para o quadro (TELAS-116, CLIENTES-087, CLIENTES-163, TELAS-397)', async () => {
    const client = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
    const { user, ctx } = await agencyWith(RoleName.Gestor, [client]);
    const colleague = await createUser({ role: RoleName.Criador, clients: [client] });
    const noDue = await createTask({
      clientId: client.id,
      assigneeId: user.id,
      dueAt: null,
      title: 'Sem prazo',
    });
    const late = await createTask({
      clientId: client.id,
      assigneeId: user.id,
      dueAt: at(-3),
      title: 'Atrasada',
    });
    const later = await createTask({
      clientId: client.id,
      assigneeId: user.id,
      dueAt: at(48),
      title: 'Depois',
    });
    await createTask({
      clientId: client.id,
      assigneeId: user.id,
      status: TaskStatus.Done,
      title: 'Concluída',
    });
    await createTask({ clientId: client.id, assigneeId: colleague.id, title: 'Do colega' });
    await createTask({
      clientId: client.id,
      assigneeId: user.id,
      deletedAt: new Date(),
      title: 'Excluída',
    });
    const page = await getAgencyDashboard(ctx, NOW);
    expect(page.myTasks).toEqual([
      {
        ulid: late.ulid,
        title: 'Atrasada',
        clientName: 'Acme Café',
        dueLabel: 'atrasada · 10/03/2026',
        overdue: true,
        href: `/painel/tarefas?cliente=${client.ulid}&mine=1`,
      },
      {
        ulid: later.ulid,
        title: 'Depois',
        clientName: 'Acme Café',
        dueLabel: '12/03/2026',
        overdue: false,
        href: `/painel/tarefas?cliente=${client.ulid}&mine=1`,
      },
      {
        ulid: noDue.ulid,
        title: 'Sem prazo',
        clientName: 'Acme Café',
        dueLabel: 'sem prazo',
        overdue: false,
        href: `/painel/tarefas?cliente=${client.ulid}&mine=1`,
      },
    ]);
  });

  it('Próximas publicações: aprovados e agendados daqui em diante, na ordem em que saem', async () => {
    const client = await createClient({ name: 'Acme Café' });
    const second = await createPost({
      clientId: client.id,
      state: 'scheduled',
      scheduledAt: at(48),
      caption: 'Segundo',
    });
    const first = await createPost({
      clientId: client.id,
      state: 'approved',
      scheduledAt: at(2),
      caption: 'Primeiro',
    });
    await createPost({
      clientId: client.id,
      state: 'scheduled',
      scheduledAt: at(-2),
      caption: 'Passado',
    });
    await createPost({
      clientId: client.id,
      state: 'draft',
      scheduledAt: at(5),
      caption: 'Rascunho',
    });
    const { ctx } = await agencyWith(RoleName.Owner);
    const page = await getAgencyDashboard(ctx, NOW);
    expect(page.upcoming.map((row) => [row.ulid, row.statusLabel, row.deadline])).toEqual([
      [first.ulid, 'Aprovado', null],
      [second.ulid, 'Agendado', null],
    ]);
  });

  it('Volume publicado no mês: todos os clientes por nome (ICU), pausados inclusive, o mês no fuso de cada cliente (TELAS-117, TELAS-224, CLIENTES-088, CLIENTES-184)', async () => {
    // 23h de 31/03 em São Paulo = 02h de 01/04 em UTC: para São Paulo ainda é março.
    const now = new Date('2026-04-01T02:00:00.000Z');
    const sp = await createClient({ name: 'zeta São Paulo', timezone: 'America/Sao_Paulo' });
    const tokyo = await createClient({ name: 'Ágape Tóquio', timezone: 'Asia/Tokyo' });
    const paused = await createClient({ name: 'beta Pausado', status: ClientStatus.Paused });
    await createPost({
      clientId: sp.id,
      state: 'published',
      publishedAt: new Date('2026-03-02T12:00:00.000Z'),
    });
    await createPost({
      clientId: sp.id,
      state: 'published',
      publishedAt: new Date('2026-03-31T20:00:00.000Z'),
    });
    await createPost({
      clientId: tokyo.id,
      state: 'published',
      publishedAt: new Date('2026-03-31T16:00:00.000Z'),
    });
    await createPost({
      clientId: tokyo.id,
      state: 'published',
      publishedAt: new Date('2026-03-20T12:00:00.000Z'),
    });
    const { ctx } = await agencyWith(RoleName.Owner);
    const page = await getAgencyDashboard(ctx, now);
    // O subtítulo é o mês no fuso da agência (São Paulo: ainda março); Tóquio já está em abril e
    // conta abril — a linha diz qual mês conta, para não ficar sob o rótulo de março.
    expect(page.monthLabel).toBe('março de 2026');
    expect(page.volume).toEqual([
      {
        clientUlid: tokyo.ulid,
        clientName: 'Ágape Tóquio',
        href: `/painel/clientes/${tokyo.ulid}`,
        published: 1,
        monthLabel: 'abril de 2026',
      },
      {
        clientUlid: paused.ulid,
        clientName: 'beta Pausado',
        href: `/painel/clientes/${paused.ulid}`,
        published: 0,
        monthLabel: null,
      },
      {
        clientUlid: sp.ulid,
        clientName: 'zeta São Paulo',
        href: `/painel/clientes/${sp.ulid}`,
        published: 2,
        monthLabel: null,
      },
    ]);
  });

  it('sem cliente: nada para contar, e o vazio diz o próximo passo conforme o papel (TELAS-426)', async () => {
    const criador = await agencyWith(RoleName.Criador);
    const page = await getAgencyDashboard(criador.ctx, NOW);
    expect(page).toMatchObject({
      hasClients: false,
      seesEveryClient: false,
      volume: [],
      stuck: [],
    });
    const owner = await agencyWith(RoleName.Owner);
    const empty = await getAgencyDashboard(owner.ctx, NOW);
    expect(empty).toMatchObject({
      hasClients: false,
      seesEveryClient: true,
      clientsHref: '/painel/clientes',
    });
    // Arquivar o único cliente deixa o painel sem cliente.
    const client = await createClient();
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, client.id));
    expect((await getAgencyDashboard(owner.ctx, NOW)).hasClients).toBe(false);
  });

  it('atalhos por permissão: "Novo post" só com cliente e posts.create; sem papel, nenhum', async () => {
    const client = await createClient();
    const gestor = await agencyWith(RoleName.Gestor, [client]);
    expect((await getAgencyDashboard(gestor.ctx, NOW)).shortcuts.map((item) => item.label)).toEqual(
      ['Novo post', 'Calendário', 'Aprovações', 'Tarefas'],
    );
    const noRole = await createUser({ role: null });
    const ctx = await contextFor(noRole);
    const page = await getAgencyDashboard(ctx, NOW);
    expect(page.shortcuts).toEqual([]);
    expect(page.hasClients).toBe(false);
  });
});
