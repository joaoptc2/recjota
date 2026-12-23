import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { metricAccountDailyPolicy, metricPostPolicy } from '@/server/authz/policies';
import { can } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { exportMetricsCsv } from '@/server/modules/metrics/csv';
import { getAgencyReports, getPortalReportsPage } from '@/server/modules/metrics/queries';
import { RoleName } from '@/shared/enums';
import type { AgencyReportsPage } from '@/shared/metrics-view';
import { CARD_BACKGROUND, contrastRatio } from '@/shared/rules/color';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createAccountMetricDaily,
  createClient,
  createPost,
  createPostMetric,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';

/**
 * Telas de relatórios e CSV (ReportsTest: painel da agência, portal enxuto, CSV; METRICAS-047 a
 * METRICAS-071, METRICAS-120 a METRICAS-137) pelas leituras do servidor, com o relógio injetado
 * em 22/09/2026 15:00 UTC — nada depende da data do dia.
 */

const NOW = new Date('2026-09-22T15:00:00.000Z');
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
const dayKey = (date: Date) => date.toISOString().slice(0, 10);
const startOfUtcDay = (date: Date) => new Date(`${dayKey(date)}T00:00:00.000Z`);
const deps = { now: NOW };

async function scenario() {
  const client = await createClient({
    name: 'Padaria Central',
    timezone: 'America/Sao_Paulo',
    brandColors: { primary: '#B45309' },
  });
  const account = await createSocialAccount({ clientId: client.id, username: 'padaria_central' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  return { client, account, gestor, ctx: await contextFor(gestor) };
}

type Scenario = Awaited<ReturnType<typeof scenario>>;

/** `seedMetrics` do ReportsTest (30 dias, dois buracos, três posts medidos, um sem alcance). */
async function seedMetrics(s: Scenario) {
  for (let i = 29; i >= 1; i -= 1) {
    if (i === 10 || i === 11) {
      continue;
    }
    await createAccountMetricDaily(s.account, {
      date: dayKey(daysAgo(i)),
      followers: 4000 + (30 - i) * 10,
      reach: 100 + i,
      impressions: null,
      profileViews: 5,
      websiteClicks: null,
    });
  }
  const post = (caption: string, days: number, extra: Record<string, unknown> = {}) =>
    createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'published',
      caption,
      publishedAt: daysAgo(days),
      externalPermalink: null,
      ...extra,
    });
  const best = await post('Post campeão do mês', 5, {
    externalPermalink: 'https://www.instagram.com/p/CAMPEAO/',
  });
  await createPostMetric(best, {
    collectedAt: startOfUtcDay(daysAgo(4)),
    reach: 1000,
    likes: 100,
    comments: 10,
    saves: 10,
    shares: 0,
    engagementRate: 12,
  });
  await createPostMetric(best, {
    collectedAt: startOfUtcDay(daysAgo(1)),
    reach: 1500,
    likes: 150,
    comments: 15,
    saves: 15,
    shares: 0,
    engagementRate: 12,
  });
  const middle = await post('Post mediano', 8);
  await createPostMetric(middle, {
    collectedAt: startOfUtcDay(daysAgo(1)),
    reach: 800,
    likes: 20,
    comments: 2,
    saves: 2,
    shares: 0,
    engagementRate: 3,
  });
  const noReach = await post('Post sem alcance', 2);
  await createPostMetric(noReach, {
    collectedAt: startOfUtcDay(daysAgo(1)),
    reach: null,
    likes: 5,
    comments: 0,
    saves: 0,
    shares: 0,
    engagementRate: null,
  });
  await post('Post ainda sem coleta', 1);
}

function asPage(result: Awaited<ReturnType<typeof getAgencyReports>>): AgencyReportsPage {
  if (result.kind !== 'page') {
    throw new Error('esperava a página');
  }
  return result;
}

describe('Relatórios da agência (getAgencyReports)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('painel com "indisponível", variação e melhores posts; troca de período; período inválido vale 30 (ReportsTest::test_painel_da_agencia_mostra_indisponivel_e_troca_de_periodo)', async () => {
    const s = await scenario();
    await seedMetrics(s);

    const page = asPage(await getAgencyReports(s.ctx, { cliente: s.client.ulid }, deps));
    const view = page.dashboard;
    expect(page.clientOptions).toEqual([{ ulid: s.client.ulid, name: 'Padaria Central' }]);
    expect(view).toMatchObject({
      mode: 'agency',
      clientUlid: s.client.ulid,
      clientName: 'Padaria Central',
      period: '30',
      rangeLabel: '24/08/2026 a 22/09/2026',
      timezoneLabel: 'fuso America/Sao_Paulo',
      csvHref: `/painel/relatorios/${s.client.ulid}/exportar.csv?dias=30`,
      hasAnyData: true,
    });
    expect(view.stats).toEqual([
      { label: 'Seguidores', value: '4.290', hint: '+280 no período', tone: 'good' },
      { label: 'Alcance', value: '3.114', hint: 'sem base de comparação', tone: 'default' },
      {
        label: 'Impressões',
        value: null,
        hint: 'soma dos dias com dado',
        tone: 'default',
      },
      {
        label: 'Engajamento médio',
        value: '7,5%',
        hint: '3 de 4 posts medidos',
        tone: 'default',
      },
    ]);
    expect(view.topPosts.map((post) => post.caption)).toEqual([
      'Post campeão do mês',
      'Post mediano',
      'Post sem alcance',
    ]);
    expect(view.topPosts[0]).toMatchObject({
      meta: '17/09/2026 · Imagem no feed',
      permalink: 'https://www.instagram.com/p/CAMPEAO/',
      reach: '1.500',
      engagement: '12,0%',
    });
    expect(view.topPosts[2]).toMatchObject({ reach: 'indisponível', engagement: 'indisponível' });
    // Dias UTC da série (31 pontos: em São Paulo o fim local cai em 23/09 UTC, METRICAS-184).
    expect(view.reachChart).toMatchObject({
      title: 'Alcance por dia',
      label: 'Alcance por dia',
      color: { light: '#B45309', dark: '#B45309' },
      startLabel: '24/08/2026',
      endLabel: '23/09/2026',
    });
    expect(view.reachChart.points).toHaveLength(31);
    expect(view.reachChart.points.find((point) => point.day === '12/09/2026')?.value).toBe(
      'indisponível',
    );
    expect(view.reachChart.segments.length).toBeGreaterThan(1);
    expect(view.followersChart).toMatchObject({
      title: 'Seguidores',
      label: 'Seguidores por dia',
      color: { light: '#059669', dark: '#059669' },
      startLabel: '4.010',
      endLabel: '4.290',
    });
    expect(view.months).toHaveLength(6);
    expect(view.months[5]).toEqual({
      month: '2026-09',
      label: 'Set/2026',
      posts: 4,
      reach: '2.110',
      followers: '4.290',
      engagement: '7,5%',
    });
    expect(view.periods.map((period) => [period.label, period.href, period.current])).toEqual([
      ['7 dias', `/painel/relatorios?cliente=${s.client.ulid}&periodo=7`, false],
      ['30 dias', `/painel/relatorios?cliente=${s.client.ulid}`, true],
      ['90 dias', `/painel/relatorios?cliente=${s.client.ulid}&periodo=90`, false],
      ['Mês atual', `/painel/relatorios?cliente=${s.client.ulid}&periodo=mes`, false],
    ]);

    const week = asPage(
      await getAgencyReports(s.ctx, { cliente: s.client.ulid, periodo: '7' }, deps),
    ).dashboard;
    expect(week.period).toBe('7');
    expect(week.topPosts.map((post) => post.caption)).toEqual([
      'Post campeão do mês',
      'Post sem alcance',
    ]);
    expect(week.csvHref).toBe(`/painel/relatorios/${s.client.ulid}/exportar.csv?dias=7`);

    const month = asPage(
      await getAgencyReports(s.ctx, { cliente: s.client.ulid, periodo: 'mes' }, deps),
    ).dashboard;
    expect(month.rangeLabel).toBe('01/09/2026 a 22/09/2026');
    // "Mês atual" exporta o mês no fuso do cliente (METRICAS-187).
    expect(month.csvHref).toBe(
      `/painel/relatorios/${s.client.ulid}/exportar.csv?dias=30&mes=2026-09`,
    );

    const invalid = asPage(
      await getAgencyReports(s.ctx, { cliente: s.client.ulid, periodo: 'invalido' }, deps),
    ).dashboard;
    expect(invalid.period).toBe('30');
  });

  it('cliente padrão é o primeiro por nome; de outro cliente → 403 pela policy; inexistente ou malformado → 404; sem cliente nenhum → volta para Clientes; sem reports.view → 403 (METRICAS-081, METRICAS-277, AUTH-332)', async () => {
    const s = await scenario();
    const other = await createClient({ name: 'Açaí do Porto' });
    // Cliente pausado continua no seletor e no CSV (só o envio mensal filtra o status, METRICAS-266).
    const paused = await createClient({ name: 'Bistrô Pausado', status: 'paused' });
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const ownerPage = asPage(await getAgencyReports(owner, {}, deps));
    expect(ownerPage.dashboard.clientName).toBe('Açaí do Porto');
    expect(ownerPage.clientOptions.map((option) => option.name)).toEqual([
      'Açaí do Porto',
      'Bistrô Pausado',
      'Padaria Central',
    ]);
    expect(
      asPage(await getAgencyReports(owner, { cliente: paused.ulid }, deps)).dashboard.clientName,
    ).toBe('Bistrô Pausado');
    expect(
      (await exportMetricsCsv(owner, { clientUlid: paused.ulid, query: {} }, deps)).filename,
    ).toBe('metricas-bistro-pausado-2026-08-24-a-2026-09-23.csv');
    // Sem dado: o estado vazio, nunca zero.
    expect(ownerPage.dashboard.hasAnyData).toBe(false);
    expect(ownerPage.dashboard.stats.map((stat) => stat.value)).toEqual([null, null, null, null]);

    await expect(getAgencyReports(s.ctx, { cliente: other.ulid }, deps)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(
      getAgencyReports(s.ctx, { cliente: '01J0000000000000000000000Z' }, deps),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(getAgencyReports(s.ctx, { cliente: 'nao-e-ulid' }, deps)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const lonely = await contextFor(await createUser({ role: RoleName.Gestor }));
    expect(await getAgencyReports(lonely, {}, deps)).toEqual({ kind: 'no-client' });
    const noRole = await contextFor(
      await createUser({ role: null, clients: [{ client: s.client, role: RoleName.Gestor }] }),
    );
    await expect(getAgencyReports(noRole, {}, deps)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('período anterior com dados: alcance "+17,9% vs. período anterior" em verde ou "-15,2% vs. período anterior" em âmbar; engajamento " · +1,44 p.p." ou " · -1,44 p.p." (METRICAS-038, METRICAS-044, METRICAS-045, METRICAS-130, METRICAS-132)', async () => {
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    // "30 dias" em 22/09 (São Paulo): dias UTC 24/08 a 23/09; o anterior, 24/07 a 23/08.
    const seed = async (
      name: string,
      reach: { current: [number, number]; previous: [number, number] },
      rates: { current: number[]; previous: number[] },
    ) => {
      const client = await createClient({ name, timezone: 'America/Sao_Paulo' });
      const account = await createSocialAccount({ clientId: client.id });
      const days = {
        current: ['2026-08-24', '2026-09-10'],
        previous: ['2026-07-24', '2026-08-23'],
      };
      for (const side of ['current', 'previous'] as const) {
        for (const [index, date] of days[side].entries()) {
          await createAccountMetricDaily(account, {
            date,
            followers: 100,
            reach: reach[side][index],
          });
        }
        for (const [index, engagementRate] of rates[side].entries()) {
          const post = await createPost({
            clientId: client.id,
            socialAccountId: account.id,
            state: 'published',
            publishedAt: new Date(
              side === 'current'
                ? `2026-09-0${index + 1}T12:00:00Z`
                : `2026-08-0${index + 1}T12:00:00Z`,
            ),
          });
          await createPostMetric(post, {
            collectedAt: startOfUtcDay(daysAgo(1)),
            reach: 100,
            engagementRate,
          });
        }
      }
      return asPage(await getAgencyReports(owner, { cliente: client.ulid }, deps)).dashboard;
    };
    const statOf = (view: AgencyReportsPage['dashboard'], label: string) =>
      view.stats.find((stat) => stat.label === label);

    const up = await seed(
      'Cresceu',
      { current: [2000, 3600], previous: [1000, 3750] },
      { current: [5, 2.88], previous: [2.5] },
    );
    expect(statOf(up, 'Alcance')).toEqual({
      label: 'Alcance',
      value: '5.600',
      hint: '+17,9% vs. período anterior',
      tone: 'good',
    });
    expect(statOf(up, 'Engajamento médio')).toMatchObject({
      value: '3,9%',
      hint: '2 de 2 posts medidos · +1,44 p.p.',
    });

    const down = await seed(
      'Caiu',
      { current: [1000, 3750], previous: [2000, 3600] },
      { current: [2.5], previous: [5, 2.88] },
    );
    expect(statOf(down, 'Alcance')).toEqual({
      label: 'Alcance',
      value: '4.750',
      hint: '-15,2% vs. período anterior',
      tone: 'warn',
    });
    expect(statOf(down, 'Engajamento médio')).toMatchObject({
      value: '2,5%',
      hint: '1 de 1 posts medidos · -1,44 p.p.',
    });
  });

  it('linha dos gráficos com 3:1 contra o cartão nos dois temas: a cor do cliente fica quando passa; quase branca escurece no claro; o preto padrão da agência (#0A0A0A) clareia no escuro (WCAG 1.4.11, METRICAS-133)', async () => {
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const pale = await createClient({ name: 'Marca Clara', brandColors: { primary: '#FEFEFE' } });
    const plain = await createClient({ name: 'Marca Padrão', brandColors: null });
    const chartOf = async (ulid: string) =>
      asPage(await getAgencyReports(owner, { cliente: ulid }, deps)).dashboard.reachChart.color;

    const paleColors = await chartOf(pale.ulid);
    expect(paleColors.light).not.toBe('#FEFEFE');
    expect(contrastRatio(paleColors.light, CARD_BACKGROUND.light)).toBeGreaterThanOrEqual(3);
    expect(paleColors.dark).toBe('#FEFEFE');

    const plainColors = await chartOf(plain.ulid);
    expect(plainColors.light).toBe('#0A0A0A');
    expect(plainColors.dark).not.toBe('#0A0A0A');
    expect(contrastRatio(plainColors.dark, CARD_BACKGROUND.dark)).toBeGreaterThanOrEqual(3);
    // Seguidores: o verde do Laravel passa nos dois temas e fica como está.
    const followers = asPage(await getAgencyReports(owner, { cliente: plain.ulid }, deps)).dashboard
      .followersChart.color;
    expect(followers).toEqual({ light: '#059669', dark: '#059669' });
  });
});

describe('Relatórios do portal (getPortalReportsPage)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('painel enxuto com os números, sem CSV e com o fuso amigável (ReportsTest::test_portal_mostra_o_painel_enxuto_sem_exportar_nem_gerar)', async () => {
    const s = await scenario();
    await seedMetrics(s);
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [s.client],
    });
    const page = await getPortalReportsPage(await contextFor(admin), {}, deps);
    expect(page.clientOptions).toHaveLength(1);
    expect(page.dashboard).toMatchObject({
      mode: 'portal',
      clientName: 'Padaria Central',
      csvHref: null,
      timezoneLabel: 'horário de Brasília',
      rangeLabel: '24/08/2026 a 22/09/2026',
    });
    expect(page.dashboard?.stats[0]).toMatchObject({ value: '4.290', hint: '+280 no período' });
    // Um cliente só: os períodos sem `?cliente=`.
    expect(page.dashboard?.periods.map((period) => period.href)).toEqual([
      '/portal/relatorios?periodo=7',
      '/portal/relatorios',
      '/portal/relatorios?periodo=90',
      '/portal/relatorios?periodo=mes',
    ]);
  });

  it('portal: a série de "Alcance por dia" termina no dia de hoje do cliente — o dia UTC seguinte, que ainda não chegou para ele, não aparece como "indisponível"; a agência mantém os dias UTC com a nota (METRICAS-185)', async () => {
    const s = await scenario();
    await seedMetrics(s);
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [s.client],
    });
    // 22/09 15:00 UTC = 12:00 em São Paulo: "30 dias" vai até 22/09 23:59 local = 23/09 02:59 UTC.
    const portal = await getPortalReportsPage(await contextFor(admin), {}, deps);
    const chart = portal.dashboard?.reachChart;
    expect(chart?.endLabel).toBe('22/09/2026');
    expect(chart?.points.at(-1)?.day).toBe('22/09/2026');
    expect(chart?.points.map((point) => point.day)).not.toContain('23/09/2026');
    expect(portal.dashboard?.followersChart.points.at(-1)?.day).toBe('22/09/2026');
    expect(portal.dashboard?.daysNote).toBeNull();
    // Os números do período não mudam: o dia cortado nunca tem dado (a coleta é do dia seguinte).
    expect(portal.dashboard?.stats[1]?.value).not.toBeNull();

    const agency = await getAgencyReports(s.ctx, {}, deps);
    if (agency.kind !== 'page') throw new Error('esperava a página');
    expect(agency.dashboard.reachChart.endLabel).toBe('23/09/2026');
    expect(agency.dashboard.reachChart.points.at(-1)).toEqual({
      day: '23/09/2026',
      value: 'indisponível',
    });
    expect(agency.dashboard.daysNote).not.toBeNull();
  });

  it('"Mês a mês" usa o mês do calendário do cliente: no último dia do mês em São Paulo (já dia 1 em UTC) os 6 meses terminam no mês local, e o post das 22:00 locais do último dia fica no mês dele (METRICAS-229, METRICAS-191)', async () => {
    const s = await scenario();
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [s.client],
    });
    // 30/09 22:00 em São Paulo = 01/10 01:00 UTC.
    const lastLocalDay = { now: new Date('2026-10-01T01:00:00.000Z') };
    await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'published',
      caption: 'Post da noite do dia 30',
      publishedAt: new Date('2026-10-01T00:30:00.000Z'),
    });
    const page = await getPortalReportsPage(await contextFor(admin), {}, lastLocalDay);
    const months = page.dashboard?.months ?? [];
    expect(months.map((month) => month.month)).toEqual([
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
    ]);
    expect(months.at(-1)?.posts).toBe(1);
  });

  it('união dos clientes do usuário: padrão = primeiro vínculo, ?cliente= troca; alheio → 403; inexistente ou arquivado → 404; visualizador abre; sem vínculo → estado vazio; sem papel → 403 (APROVACAO-068, APROVACAO-211, TELAS-420)', async () => {
    const s = await scenario();
    await seedMetrics(s);
    const second = await createClient({ name: 'Bonsai Studio', timezone: 'Europe/Lisbon' });
    const alien = await createClient({ name: 'Outro Cliente' });
    const both = await createUser({
      role: RoleName.ClientViewer,
      type: 'client',
      clients: [{ client: second }, { client: s.client }],
    });
    const ctx = await contextFor(both);

    const first = await getPortalReportsPage(ctx, {}, deps);
    expect(first.clientOptions.map((option) => option.name)).toEqual([
      'Bonsai Studio',
      'Padaria Central',
    ]);
    expect(first.dashboard?.clientName).toBe('Bonsai Studio');
    expect(first.dashboard?.hasAnyData).toBe(false);
    expect(first.dashboard?.timezoneLabel).toBe('Europe/Lisbon');
    expect(first.dashboard?.periods[0]?.href).toBe(
      `/portal/relatorios?cliente=${second.ulid}&periodo=7`,
    );

    const chosen = await getPortalReportsPage(ctx, { cliente: s.client.ulid }, deps);
    expect(chosen.dashboard?.clientName).toBe('Padaria Central');
    expect(chosen.dashboard?.stats[0]?.value).toBe('4.290');

    await expect(getPortalReportsPage(ctx, { cliente: alien.ulid }, deps)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(
      getPortalReportsPage(ctx, { cliente: '01J0000000000000000000000Z' }, deps),
    ).rejects.toBeInstanceOf(NotFoundError);
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, second.id));
    const afterArchive = await contextFor(both);
    await expect(
      getPortalReportsPage(afterArchive, { cliente: second.ulid }, deps),
    ).rejects.toBeInstanceOf(NotFoundError);
    // Arquivado o primeiro vínculo, o padrão passa a ser o outro cliente.
    expect((await getPortalReportsPage(afterArchive, {}, deps)).dashboard?.clientName).toBe(
      'Padaria Central',
    );

    const lonely = await contextFor(
      await createUser({ role: RoleName.ClientViewer, type: 'client' }),
    );
    expect(await getPortalReportsPage(lonely, {}, deps)).toEqual({
      dashboard: null,
      clientOptions: [],
      pdfs: null,
    });
    const noRole = await contextFor(
      await createUser({
        role: null,
        type: 'client',
        clients: [{ client: s.client, role: RoleName.ClientViewer }],
      }),
    );
    await expect(getPortalReportsPage(noRole, {}, deps)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('CSV (exportMetricsCsv)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('duas seções com células vazias para indisponível, BOM e nome com as datas UTC (ReportsTest::test_csv_traz_as_duas_secoes_com_celulas_vazias_para_indisponivel)', async () => {
    const s = await scenario();
    await seedMetrics(s);

    const file = await exportMetricsCsv(
      s.ctx,
      { clientUlid: s.client.ulid, query: { dias: '30' } },
      deps,
    );
    expect(file.filename).toBe('metricas-padaria-central-2026-08-24-a-2026-09-23.csv');
    expect(file.content.startsWith('﻿"# Métricas da conta por dia";;;;;;\n')).toBe(true);
    expect(file.content).toContain(
      '\ndata;conta;seguidores;alcance;impressoes;visitas_ao_perfil;cliques_no_site\n',
    );
    // "@" no começo vira texto para o Excel (METRICAS-294): sem a fórmula, sem o #NOME?.
    expect(file.content).toContain("\n2026-09-21;'@padaria_central;4290;101;;5;\n");
    expect(file.content).toContain('\n\n"# Posts publicados (última coleta)";;;;;;;;;;\n');
    expect(file.content).toContain(
      '\npublicado_em;conta;tipo;legenda;link;alcance;curtidas;comentarios;salvos;compartilhamentos;engajamento_pct\n',
    );
    expect(file.content).toContain(
      `"17/09/2026 12:00";'@padaria_central;"Imagem no feed";"Post campeão do mês";https://www.instagram.com/p/CAMPEAO/;1500;150;15;15;0;12,00\n`,
    );
    expect(file.content).toMatch(/"Post sem alcance";;;5;0;0;0;\n/);
    // Post sem coleta: as métricas vazias, não zero.
    expect(file.content).toMatch(/"Post ainda sem coleta";;;;;;;\n$/);
    // Ordem: mais antigo primeiro.
    expect(file.content.indexOf('Post mediano')).toBeLessThan(
      file.content.indexOf('Post campeão do mês'),
    );
    const dailyLines = file.content.split('\n').filter((line) => /^2026-\d\d-\d\d;/.test(line));
    expect(dailyLines).toHaveLength(27);
    expect(dailyLines[0]?.startsWith('2026-08-24;')).toBe(true);

    const other = await contextFor(
      await createUser({ role: RoleName.Gestor, clients: [await createClient()] }),
    );
    await expect(
      exportMetricsCsv(other, { clientUlid: s.client.ulid, query: {} }, deps),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      exportMetricsCsv(s.ctx, { clientUlid: '01J0000000000000000000000Z', query: {} }, deps),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('período: `mes` é o mês do calendário do cliente (dias 1 ao último, sem o 1º dia seguinte em UTC; posts pelas bordas locais, METRICAS-186); `dias` fora de 7/30/90 vale 30; mês 13 é ignorado; slug vazio vira "cliente"; texto que vira fórmula ganha apóstrofo; conta desconectada fica nas duas seções (METRICAS-070, METRICAS-188, METRICAS-264, METRICAS-294)', async () => {
    const s = await scenario();
    await createAccountMetricDaily(s.account, { date: '2026-08-31', followers: 1, reach: 1 });
    await createAccountMetricDaily(s.account, { date: '2026-09-01', followers: 2, reach: 2 });
    await createAccountMetricDaily(s.account, { date: '2026-10-01', followers: 3, reach: 3 });
    await createAccountMetricDaily(s.account, { date: '2026-10-02', followers: 4, reach: 4 });
    const old = await createSocialAccount({
      clientId: s.client.id,
      username: 'conta_antiga',
      deletedAt: new Date('2026-09-05T00:00:00Z'),
    });
    await createAccountMetricDaily(old, { date: '2026-09-02', followers: 7, reach: 7 });
    await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'published',
      caption: '=HYPERLINK("http://exemplo.test","clique")\nsegunda linha',
      publishedAt: new Date('2026-09-10T12:00:00Z'),
    });
    await createPost({
      clientId: s.client.id,
      socialAccountId: old.id,
      state: 'published',
      caption: 'da conta antiga',
      publishedAt: new Date('2026-09-03T12:00:00Z'),
    });

    const september = await exportMetricsCsv(
      s.ctx,
      { clientUlid: s.client.ulid, query: { mes: '2026-09' } },
      deps,
    );
    expect(september.filename).toBe('metricas-padaria-central-2026-09-01-a-2026-09-30.csv');
    const days = september.content
      .split('\n')
      .filter((line) => /^2026-\d\d-\d\d;/.test(line))
      .map((line) => line.slice(0, 10));
    // O dia 01/10 (UTC) é o 1º de outubro no calendário do cliente: fica no CSV de outubro, não
    // no de setembro (decisão do mês, ARQUITETURA §28).
    expect(days).toEqual(['2026-09-01', '2026-09-02']);
    // A conta desconectada (soft delete) continua na seção 1, com o "@" dela (METRICAS-059).
    expect(september.content).toContain("\n2026-09-02;'@conta_antiga;7;7;800;20;3\n");
    expect(september.content).toContain(
      `"'=HYPERLINK(""http://exemplo.test"",""clique"") segunda linha"`,
    );
    // O post da conta desconectada continua na seção 2, com a coluna `conta` vazia (METRICAS-264).
    expect(september.content).toContain(
      '\n"03/09/2026 09:00";;"Imagem no feed";"da conta antiga";',
    );

    const fallback = await exportMetricsCsv(
      s.ctx,
      { clientUlid: s.client.ulid, query: { dias: '45', mes: '2026-13' } },
      deps,
    );
    expect(fallback.filename).toBe('metricas-padaria-central-2026-08-24-a-2026-09-23.csv');

    const symbols = await createClient({ name: '★ ★', timezone: 'UTC' });
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const empty = await exportMetricsCsv(
      owner,
      { clientUlid: symbols.ulid, query: { dias: '7' } },
      deps,
    );
    expect(empty.filename).toBe('metricas-cliente-2026-09-16-a-2026-09-22.csv');
    // Sem conta e sem post: só os títulos e os cabeçalhos.
    expect(empty.content.split('\n')).toHaveLength(6);
  });

  it('só a agência exporta: usuário do cliente vinculado (visualizador ou admin, com reports.view e view no cliente) recebe 403 do próprio caso de uso, sem depender do route handler (METRICAS-103)', async () => {
    const s = await scenario();
    await seedMetrics(s);
    for (const role of [RoleName.ClientViewer, RoleName.ClientAdmin]) {
      const portal = await contextFor(
        await createUser({ role, type: 'client', clients: [s.client] }),
      );
      await expect(
        exportMetricsCsv(portal, { clientUlid: s.client.ulid, query: { dias: '30' } }, deps),
        role,
      ).rejects.toBeInstanceOf(ForbiddenError);
      // Nem a existência do cliente vaza: inexistente também é 403 para o portal.
      await expect(
        exportMetricsCsv(portal, { clientUlid: '01J0000000000000000000000Z', query: {} }, deps),
        role,
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});

describe('políticas das métricas', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('linha diária e coleta do post: viewAny = reports.view; view segue a conta (ou o post) e o cliente; excluído nega até ao owner; criar, editar e apagar nunca (AUTH-150, AUTH-151, METRICAS-100, METRICAS-101)', async () => {
    const s = await scenario();
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const viewer = await contextFor(
      await createUser({ role: RoleName.ClientViewer, type: 'client', clients: [s.client] }),
    );
    const stranger = await contextFor(
      await createUser({ role: RoleName.Gestor, clients: [await createClient()] }),
    );
    const noRole = await contextFor(
      await createUser({ role: null, clients: [{ client: s.client, role: RoleName.Gestor }] }),
    );
    const post = await createPost({ clientId: s.client.id, state: 'published' });
    const daily = { socialAccount: s.account };
    const collected = { post };

    for (const ctx of [owner, s.ctx, viewer]) {
      expect(can(ctx, metricAccountDailyPolicy, 'viewAny')).toBe(true);
      expect(can(ctx, metricAccountDailyPolicy, 'view', daily)).toBe(true);
      expect(can(ctx, metricPostPolicy, 'viewAny')).toBe(true);
      expect(can(ctx, metricPostPolicy, 'view', collected)).toBe(true);
    }
    expect(can(stranger, metricAccountDailyPolicy, 'view', daily)).toBe(false);
    expect(can(stranger, metricPostPolicy, 'view', collected)).toBe(false);
    expect(can(noRole, metricAccountDailyPolicy, 'viewAny')).toBe(false);
    expect(can(noRole, metricPostPolicy, 'view', collected)).toBe(false);
    expect(
      can(owner, metricAccountDailyPolicy, 'view', {
        socialAccount: { ...s.account, deletedAt: NOW },
      }),
    ).toBe(false);
    expect(can(owner, metricAccountDailyPolicy, 'view', { socialAccount: null })).toBe(false);
    expect(can(owner, metricPostPolicy, 'view', { post: { ...post, deletedAt: NOW } })).toBe(false);
    for (const action of ['update', 'delete'] as const) {
      expect(can(owner, metricAccountDailyPolicy, action, daily)).toBe(false);
      expect(can(owner, metricPostPolicy, action, collected)).toBe(false);
    }
    expect(can(owner, metricAccountDailyPolicy, 'create')).toBe(false);
    expect(can(owner, metricPostPolicy, 'create')).toBe(false);
  });
});
