import { describe, expect, it } from 'vitest';
import { PostType } from '@/shared/enums';
import {
  addUtcDays,
  averageEngagement,
  buildCsv,
  CSV_BOM,
  csvField,
  csvFilename,
  csvParamsFor,
  csvRange,
  csvText,
  dailySeries,
  dashboardRange,
  ENGAGEMENT_RATE_MAX,
  engagementChangePoints,
  engagementHint,
  engagementRateOf,
  followersAtEdge,
  followersDelta,
  followersHint,
  followersTone,
  formatMetricNumber,
  formatMetricPercent,
  lastSixMonths,
  metricsCsv,
  parseCsvQuery,
  parseMetricsPeriod,
  phpNumberFormat,
  phpRound,
  polyline,
  previousUtcDayRange,
  rangeLabel,
  reachChangePercent,
  reachHint,
  reachTone,
  shortMonthLabel,
  sortTopPosts,
  sumOrNull,
  topPostCaption,
  utcDayRange,
} from '@/shared/rules/metrics';

// Lógica pura das métricas (MetricsSummary, MetricsPeriodSummary, MediaInsights, MetricsDashboard
// e CsvExporter do Laravel). Os testes rodam com TZ=America/Manaus: nada pode depender do fuso
// da máquina.

describe('arredondamento e formatação do PHP (METRICAS-285)', () => {
  it('round do PHP: metade para longe do zero com pré-arredondamento; nunca −0', () => {
    expect(phpRound(1.005, 2)).toBe(1.01);
    expect(phpRound(-12.25, 1)).toBe(-12.3);
    expect(phpRound(2.5, 0)).toBe(3);
    expect(phpRound(-2.5, 0)).toBe(-3);
    expect(phpRound(7.249, 2)).toBe(7.25);
    expect(phpRound(-0.04, 1)).toBe(0);
    expect(Object.is(phpRound(-0.04, 1), -0)).toBe(false);
    expect(phpRound(9.75, 4)).toBe(9.75);
  });

  it('number_format: milhar em ponto, vírgula decimal, arredondamento do PHP, sem "-0"', () => {
    expect(phpNumberFormat(4290, 0)).toBe('4.290');
    expect(phpNumberFormat(1234567.891, 2)).toBe('1.234.567,89');
    expect(phpNumberFormat(2.5, 0)).toBe('3');
    expect(phpNumberFormat(1.005, 2)).toBe('1,01');
    expect(phpNumberFormat(-0.04, 1)).toBe('0,0');
    expect(phpNumberFormat(-1280, 0)).toBe('-1.280');
    expect(phpNumberFormat(1234.5, 2, '')).toBe('1234,50');
    // Arredondamento duplo: média 7,249 → 7,25 (2 casas) → "7,3" com 1 casa.
    expect(phpNumberFormat(phpRound(7.249, 2), 1)).toBe('7,3');
  });

  it('número e percentual: "indisponível" para nulo, zero de verdade é zero', () => {
    expect(formatMetricNumber(null)).toBe('indisponível');
    expect(formatMetricNumber(0)).toBe('0');
    expect(formatMetricNumber(4290)).toBe('4.290');
    expect(formatMetricPercent(null)).toBe('indisponível');
    expect(formatMetricPercent(7.5)).toBe('7,5%');
    expect(formatMetricPercent(12.5, true)).toBe('+12,5%');
    expect(formatMetricPercent(0, true)).toBe('0,0%');
    expect(formatMetricPercent(-3.2, true)).toBe('-3,2%');
  });
});

describe('variações e engajamento (METRICAS-018, METRICAS-043 a METRICAS-045, METRICAS-201, METRICAS-202)', () => {
  it('variação de seguidores: fim − início; nula se faltar uma ponta', () => {
    expect(followersDelta(4010, 4290)).toBe(280);
    expect(followersDelta(null, 4290)).toBeNull();
    expect(followersDelta(4290, null)).toBeNull();
    expect(followersHint(1280)).toBe('+1.280 no período');
    expect(followersHint(0)).toBe('+0 no período');
    expect(followersHint(-35)).toBe('-35 no período');
    expect(followersHint(null)).toBe('variação indisponível');
    expect(followersTone(0)).toBe('good');
    expect(followersTone(-1)).toBe('alert');
    expect(followersTone(null)).toBe('default');
  });

  it('variação do alcance: 1 casa; sem base com anterior nulo ou zero (não divide por zero)', () => {
    expect(reachChangePercent(1125, 1000)).toBe(12.5);
    expect(reachChangePercent(1000, 0)).toBeNull();
    expect(reachChangePercent(null, 1000)).toBeNull();
    expect(reachChangePercent(1000, null)).toBeNull();
    expect(reachChangePercent(999, 1000)).toBe(-0.1);
    expect(reachChangePercent(9999, 10000)).toBe(0);
    expect(reachHint(12.5)).toBe('+12,5% vs. período anterior');
    expect(reachHint(0)).toBe('0,0% vs. período anterior');
    expect(reachHint(null)).toBe('sem base de comparação');
    expect(reachTone(-0.1)).toBe('warn');
    expect(reachTone(0)).toBe('good');
    expect(reachTone(null)).toBe('default');
  });

  it('engajamento em pontos percentuais: 2 casas; dica "{m} de {n} posts medidos · +x,xx p.p."', () => {
    expect(engagementChangePoints(7.5, 7.25)).toBe(0.25);
    expect(engagementChangePoints(null, 7.25)).toBeNull();
    expect(engagementHint(3, 4, 0.25)).toBe('3 de 4 posts medidos · +0,25 p.p.');
    expect(engagementHint(3, 4, 0)).toBe('3 de 4 posts medidos · +0,00 p.p.');
    expect(engagementHint(3, 4, -1.5)).toBe('3 de 4 posts medidos · -1,50 p.p.');
    expect(engagementHint(0, 0, null)).toBe('0 de 0 posts medidos');
  });

  it('taxa de engajamento: interações / alcance × 100 com 4 casas; nulos contam 0; sem alcance, nula', () => {
    expect(engagementRateOf({ reach: 3200, likes: 240, comments: 18, saves: 45, shares: 9 })).toBe(
      9.75,
    );
    expect(
      engagementRateOf({ reach: 3, likes: 1, comments: null, saves: null, shares: null }),
    ).toBe(33.3333);
    expect(
      engagementRateOf({ reach: null, likes: 240, comments: 18, saves: 45, shares: 9 }),
    ).toBeNull();
    expect(engagementRateOf({ reach: 0, likes: 10, comments: 0, saves: 0, shares: 0 })).toBeNull();
    // Story sem curtidas e comentários: zero de verdade, não indisponível (METRICAS-287).
    expect(engagementRateOf({ reach: 100, likes: 0, comments: 0, saves: null, shares: null })).toBe(
      0,
    );
    // Não cabe em numeric(8,4): indisponível em vez de erro de banco (METRICAS-290).
    expect(ENGAGEMENT_RATE_MAX).toBe(9999.9999);
    expect(engagementRateOf({ reach: 1, likes: 100, comments: 0, saves: 0, shares: 0 })).toBeNull();
    expect(engagementRateOf({ reach: 1, likes: 99, comments: 0, saves: 0, shares: 0 })).toBe(9900);
  });
});

describe('agregações do resumo (METRICAS-034 a METRICAS-041, METRICAS-194, METRICAS-199, METRICAS-200, METRICAS-260)', () => {
  it('soma nula quando nenhum dia informou; média só entre as taxas que existem', () => {
    expect(sumOrNull([null, null])).toBeNull();
    expect(sumOrNull([])).toBeNull();
    expect(sumOrNull([0, null])).toBe(0);
    expect(sumOrNull([5, null, 7])).toBe(12);
    expect(averageEngagement([12, 3, null])).toBe(7.5);
    expect(averageEngagement([null])).toBeNull();
    expect(averageEngagement([7.249, 7.249])).toBe(7.25);
  });

  it('seguidores na ponta: soma das contas com dado no primeiro/último dia com seguidores', () => {
    const rows = [
      { date: '2026-09-02', followers: 100, reach: 1 },
      { date: '2026-09-01', followers: null, reach: 1 },
      { date: '2026-09-02', followers: 50, reach: 1 },
      { date: '2026-09-05', followers: 120, reach: null },
      { date: '2026-09-06', followers: null, reach: 9 },
    ];
    expect(followersAtEdge(rows, true)).toBe(150);
    expect(followersAtEdge(rows, false)).toBe(120);
    expect(followersAtEdge([{ date: '2026-09-01', followers: null, reach: 1 }], true)).toBe(
      undefined,
    );
  });

  it('série diária: um ponto por dia UTC; dia sem coleta tem os dois nulos; contas somadas', () => {
    const series = dailySeries(
      [
        { date: '2026-09-01', followers: 10, reach: 5 },
        { date: '2026-09-01', followers: 20, reach: null },
        { date: '2026-09-03', followers: null, reach: 7 },
      ],
      '2026-08-31',
      '2026-09-03',
    );
    expect(series).toEqual([
      { date: '2026-08-31', reach: null, followers: null },
      { date: '2026-09-01', reach: 5, followers: 30 },
      { date: '2026-09-02', reach: null, followers: null },
      { date: '2026-09-03', reach: 7, followers: null },
    ]);
  });

  it('melhores posts: taxa desc (nula depois de 0), alcance desc no empate, mais recente primeiro; até 5', () => {
    const posts = [
      { id: 'a', engagementRate: 3, reach: 800 },
      { id: 'b', engagementRate: null, reach: 9000 },
      { id: 'c', engagementRate: 12, reach: 1000 },
      { id: 'd', engagementRate: 0, reach: 10 },
      { id: 'e', engagementRate: 12, reach: 1500 },
      { id: 'f', engagementRate: 3, reach: 800 },
      { id: 'g', engagementRate: 3, reach: null },
    ];
    expect(sortTopPosts(posts).map((post) => post.id)).toEqual(['e', 'c', 'a', 'f', 'g']);
    expect(sortTopPosts(posts, 10).map((post) => post.id)).toEqual([
      'e',
      'c',
      'a',
      'f',
      'g',
      'd',
      'b',
    ]);
  });

  it('meses: rótulo curto em pt-BR e os 6 meses que terminam no mês UTC do fim', () => {
    expect(shortMonthLabel('2026-09')).toBe('Set/2026');
    expect(shortMonthLabel('2027-02')).toBe('Fev/2027');
    expect(lastSixMonths('2026-09-23')).toEqual([
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
    ]);
    expect(lastSixMonths('2027-02-01')).toEqual([
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
    ]);
  });

  it('dias UTC inteiros e o período anterior de mesma duração', () => {
    const range = utcDayRange(new Date('2026-08-24T03:00:00Z'), new Date('2026-09-23T02:59:59Z'));
    expect(range.fromDay).toBe('2026-08-24');
    expect(range.toDay).toBe('2026-09-23');
    expect(range.from.toISOString()).toBe('2026-08-24T00:00:00.000Z');
    expect(range.to.toISOString()).toBe('2026-09-23T23:59:59.999Z');
    const previous = previousUtcDayRange(range);
    expect(previous.fromDay).toBe('2026-07-24');
    expect(previous.toDay).toBe('2026-08-23');
    expect(addUtcDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('gráfico (METRICAS-068, METRICAS-204)', () => {
  it('sem valor conhecido não desenha nada; dia nulo quebra a linha (buraco, não zero)', () => {
    expect(polyline([null, null])).toEqual([]);
    expect(polyline([100, 200, null, 150, 100])).toEqual(['0,95 25,5', '75,50 100,95']);
  });

  it('todos iguais ficam na base (y = 95); ponto isolado vira segmento de um ponto', () => {
    expect(polyline([7, 7, 7])).toEqual(['0,95 50,95 100,95']);
    expect(polyline([null, 5, null])).toEqual(['50,95']);
    expect(polyline([5])).toEqual(['0,95']);
  });
});

describe('período do painel e do CSV no fuso do cliente (METRICAS-063, METRICAS-064, METRICAS-070, METRICAS-071, METRICAS-083, METRICAS-184, METRICAS-188, METRICAS-268)', () => {
  const now = new Date('2026-09-22T15:00:00Z');

  it('período: só 7, 30, 90 e "mes"; o resto vale 30', () => {
    expect(parseMetricsPeriod('7')).toBe('7');
    expect(parseMetricsPeriod('mes')).toBe('mes');
    expect(parseMetricsPeriod('invalido')).toBe('30');
    expect(parseMetricsPeriod(undefined)).toBe('30');
    expect(parseMetricsPeriod(['90', '7'])).toBe('90');
  });

  it('São Paulo: "30 dias" vai de 24/08 00:00 local a 22/09 23:59:59 local, em UTC', () => {
    const range = dashboardRange('30', now, 'America/Sao_Paulo');
    expect(range.from.toISOString()).toBe('2026-08-24T03:00:00.000Z');
    expect(range.to.toISOString()).toBe('2026-09-23T02:59:59.999Z');
    expect(rangeLabel(range, 'America/Sao_Paulo')).toBe('24/08/2026 a 22/09/2026');
    // Ampliado para dias UTC inteiros: 31 dias UTC (METRICAS-184).
    const days = utcDayRange(range.from, range.to);
    expect(dailySeries([], days.fromDay, days.toDay)).toHaveLength(31);
  });

  it('Lisboa (UTC+1 no verão): o início recua para o dia UTC anterior', () => {
    const range = dashboardRange('30', now, 'Europe/Lisbon');
    expect(range.from.toISOString()).toBe('2026-08-23T23:00:00.000Z');
    expect(utcDayRange(range.from, range.to).fromDay).toBe('2026-08-23');
  });

  it('"Mês atual" começa no dia 1 local; 7 dias e 90 dias contam a partir de hoje local', () => {
    expect(dashboardRange('mes', now, 'America/Sao_Paulo').from.toISOString()).toBe(
      '2026-09-01T03:00:00.000Z',
    );
    expect(dashboardRange('7', now, 'America/Sao_Paulo').from.toISOString()).toBe(
      '2026-09-16T03:00:00.000Z',
    );
    expect(dashboardRange('90', now, 'UTC').from.toISOString()).toBe('2026-06-25T00:00:00.000Z');
    // Às 01:00 UTC de 01/10, em São Paulo ainda é 30/09: o mês local é setembro.
    expect(
      dashboardRange(
        'mes',
        new Date('2026-10-01T01:00:00Z'),
        'America/Sao_Paulo',
      ).from.toISOString(),
    ).toBe('2026-09-01T03:00:00.000Z');
  });

  it('CSV: dias só 7/30/90; mes só AAAA-MM com mês 01–12 (sem transbordo); nada gera erro', () => {
    expect(parseCsvQuery({ dias: '7' })).toEqual({ days: 7, month: null });
    expect(parseCsvQuery({ dias: '7abc', mes: '2026-13' })).toEqual({ days: 30, month: null });
    expect(parseCsvQuery({ dias: '90', mes: '2026-00' })).toEqual({ days: 90, month: null });
    expect(parseCsvQuery({ mes: '2026-09' })).toEqual({ days: 30, month: '2026-09' });
    // Mês inteiro no fuso do cliente, mesmo pedido no dia 31 (sem o transbordo do Carbon).
    const month = csvRange(
      { days: 30, month: '2026-09' },
      new Date('2026-10-31T15:00:00Z'),
      'America/Sao_Paulo',
    );
    expect(month.from.toISOString()).toBe('2026-09-01T03:00:00.000Z');
    expect(month.to.toISOString()).toBe('2026-10-01T02:59:59.999Z');
    const february = csvRange({ days: 30, month: '2028-02' }, now, 'UTC');
    expect(february.to.toISOString()).toBe('2028-02-29T23:59:59.999Z');
    expect(csvRange({ days: 7, month: null }, now, 'America/Sao_Paulo')).toEqual(
      dashboardRange('7', now, 'America/Sao_Paulo'),
    );
  });

  it('CSV: `mes` só com ano de 2000 a 2100; o ano do mês nunca passa pela regra dos dois dígitos do Date.UTC (METRICAS-282)', () => {
    expect(parseCsvQuery({ mes: '9999-12' })).toEqual({ days: 30, month: null });
    expect(parseCsvQuery({ dias: '7', mes: '0050-01' })).toEqual({ days: 7, month: null });
    expect(parseCsvQuery({ mes: '1999-12' })).toEqual({ days: 30, month: null });
    expect(parseCsvQuery({ mes: '2101-01' })).toEqual({ days: 30, month: null });
    expect(parseCsvQuery({ mes: '2000-01' })).toEqual({ days: 30, month: '2000-01' });
    expect(parseCsvQuery({ mes: '2100-12' })).toEqual({ days: 30, month: '2100-12' });
    // O intervalo do mês continua no ano pedido mesmo abaixo de 100 (antes: "0050-02" → 1950).
    const ancient = csvRange({ days: 30, month: '0050-02' }, now, 'UTC');
    expect(ancient.from.getUTCFullYear()).toBe(50);
    expect(ancient.from.toISOString()).toBe('0050-02-01T00:00:00.000Z');
    expect(ancient.to.toISOString()).toBe('0050-02-28T23:59:59.999Z');
  });

  it('"Exportar CSV": dias do período; em "Mês atual", 30 e o mês local (único critério de mês, METRICAS-298)', () => {
    expect(csvParamsFor('7', now, 'America/Sao_Paulo')).toEqual({ dias: '7' });
    expect(csvParamsFor('mes', now, 'America/Sao_Paulo')).toEqual({ dias: '30', mes: '2026-09' });
    // 01/10 01:00 UTC: em São Paulo ainda é setembro; em Tóquio, outubro.
    const turn = new Date('2026-10-01T01:00:00Z');
    expect(csvParamsFor('mes', turn, 'America/Sao_Paulo').mes).toBe('2026-09');
    expect(csvParamsFor('mes', turn, 'Asia/Tokyo').mes).toBe('2026-10');
  });
});

describe('CSV (METRICAS-058 a METRICAS-062, METRICAS-152, METRICAS-294)', () => {
  it('campo como o fputcsv: aspas só com ; aspas espaço tab ou quebra; aspas duplicadas; sem escape', () => {
    expect(csvField(null)).toBe('');
    expect(csvField(0)).toBe('0');
    expect(csvField('simples')).toBe('simples');
    expect(csvField('Post sem alcance')).toBe('"Post sem alcance"');
    expect(csvField('a;b')).toBe('"a;b"');
    expect(csvField('diz "oi"')).toBe('"diz ""oi"""');
    expect(csvField('barra\\invertida')).toBe('barra\\invertida');
    expect(csvField('22/09/2026 12:00')).toBe('"22/09/2026 12:00"');
  });

  it('BOM, ; e \\n; linha vazia sai só "\\n"', () => {
    expect(buildCsv([['a', null, 1], [], ['b']])).toBe(`${CSV_BOM}a;;1\n\nb\n`);
  });

  it('texto que o Excel leria como fórmula ganha apóstrofo (decisão, METRICAS-294)', () => {
    expect(csvText('=HYPERLINK("x")')).toBe('\'=HYPERLINK("x")');
    expect(csvText('@conta')).toBe("'@conta");
    expect(csvText('- item')).toBe("'- item");
    expect(csvText('+55')).toBe("'+55");
    expect(csvText('Legenda normal')).toBe('Legenda normal');
    expect(csvText(null)).toBeNull();
    // As formas de largura total, que o Excel em alguns idiomas converte em fórmula.
    expect(csvText('＝1+1')).toBe("'＝1+1");
    expect(csvText('＋55')).toBe("'＋55");
    expect(csvText('－1')).toBe("'－1");
    expect(csvText('＠SUM(1)')).toBe("'＠SUM(1)");
    expect(csvText('Ｂom dia')).toBe('Ｂom dia');
  });

  it('as duas seções com célula vazia para indisponível; engajamento com vírgula e sem milhar', () => {
    const csv = metricsCsv(
      [
        {
          date: '2026-09-21',
          account: '@conta',
          followers: 4290,
          reach: 101,
          impressions: null,
          profileViews: 5,
          websiteClicks: null,
        },
      ],
      [
        {
          publishedAt: '17/09/2026 12:00',
          account: '@conta',
          type: PostType.FeedImage,
          caption: 'Post sem alcance',
          permalink: null,
          reach: null,
          likes: 5,
          comments: 0,
          saves: 0,
          shares: 0,
          engagementRate: null,
        },
        {
          publishedAt: '15/09/2026 09:30',
          account: null,
          type: PostType.Reel,
          caption: 'linha 1\r\nlinha 2',
          permalink: 'https://www.instagram.com/p/abc/',
          reach: 1500,
          likes: 150,
          comments: 15,
          saves: 15,
          shares: 0,
          engagementRate: 1234.5,
        },
      ],
    );
    expect(csv.startsWith(`${CSV_BOM}"# Métricas da conta por dia";;;;;;\n`)).toBe(true);
    expect(csv).toContain(
      'data;conta;seguidores;alcance;impressoes;visitas_ao_perfil;cliques_no_site\n',
    );
    expect(csv).toContain("2026-09-21;'@conta;4290;101;;5;\n");
    expect(csv).toContain('\n\n"# Posts publicados (última coleta)";;;;;;;;;;\n');
    expect(csv).toContain(
      'publicado_em;conta;tipo;legenda;link;alcance;curtidas;comentarios;salvos;compartilhamentos;engajamento_pct\n',
    );
    expect(csv).toMatch(/"Post sem alcance";;;5;0;0;0;\n/);
    expect(csv).toContain(
      '"15/09/2026 09:30";;Reel;"linha 1  linha 2";https://www.instagram.com/p/abc/;1500;150;15;15;0;1234,50\n',
    );
  });

  it('nome do arquivo com as datas UTC do intervalo; slug vazio vira "cliente"', () => {
    const range = utcDayRange(
      new Date('2026-08-24T03:00:00Z'),
      new Date('2026-09-23T02:59:59.999Z'),
    );
    expect(csvFilename('padaria-central', range)).toBe(
      'metricas-padaria-central-2026-08-24-a-2026-09-23.csv',
    );
    expect(csvFilename('', range)).toBe('metricas-cliente-2026-08-24-a-2026-09-23.csv');
  });
});

describe('legenda dos melhores posts (METRICAS-135, METRICAS-230, METRICAS-262)', () => {
  it('até 70 de largura com "..."; vazia e "0" viram "Sem legenda"', () => {
    expect(topPostCaption(null)).toBe('Sem legenda');
    expect(topPostCaption('')).toBe('Sem legenda');
    expect(topPostCaption('0')).toBe('Sem legenda');
    expect(topPostCaption('Curta')).toBe('Curta');
    expect(topPostCaption('a'.repeat(71))).toBe(`${'a'.repeat(70)}...`);
    expect(topPostCaption('界'.repeat(40))).toBe(`${'界'.repeat(35)}...`);
  });
});
