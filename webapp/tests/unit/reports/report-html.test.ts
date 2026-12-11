import { describe, expect, it } from 'vitest';
import type { MetricsSummary } from '@/server/modules/metrics/summary';
import { buildMonthlyReportPage, escapeHtml } from '@/server/modules/reports/html';
import { PostType } from '@/shared/enums';
import { contrastRatio } from '@/shared/rules/color';

// A página do PDF (reports/monthly.blade.php, METRICAS-142 a METRICAS-150, METRICAS-247,
// METRICAS-299): textos, ordem, formatação, escape e white-label.

/** O primeiro post do ranking do resumo padrão. */
function firstPost(): MetricsSummary['topPosts'][number] {
  const post = summary().topPosts[0];
  if (post === undefined) {
    throw new Error('O resumo padrão precisa de um post no ranking.');
  }
  return post;
}

function summary(overrides: Partial<MetricsSummary> = {}): MetricsSummary {
  const daily = Array.from({ length: 30 }, (_, index) => ({
    date: `2026-09-${String(index + 1).padStart(2, '0')}`,
    reach: index === 3 ? null : 100 + index,
    followers: 4000 + index * 10,
  }));
  return {
    from: '2026-09-01T03:00:00.000Z',
    to: '2026-10-01T02:59:59.999Z',
    fromDay: '2026-09-01',
    toDay: '2026-09-30',
    followersStart: 4000,
    followersEnd: 4290,
    reach: 3521,
    impressions: null,
    profileViews: 145,
    websiteClicks: null,
    postsPublished: 3,
    postsMeasured: 2,
    engagementRate: 7,
    previousReach: 3000,
    previousEngagementRate: 5,
    topPosts: [
      {
        ulid: '01J00000000000000000000001',
        caption: 'Post campeão do mês',
        type: PostType.FeedImage,
        publishedAt: '2026-09-17T12:00:00.000Z',
        permalink: null,
        accountHandle: '@padaria_central',
        thumbUrl: null,
        thumbAlt: null,
        reach: 1500,
        likes: 150,
        comments: 15,
        saves: 15,
        shares: 0,
        engagementRate: 12,
      },
    ],
    daily,
    months: [
      {
        month: '2026-08',
        label: 'Ago/2026',
        posts: 0,
        reach: null,
        followers: null,
        engagement: null,
      },
      {
        month: '2026-09',
        label: 'Set/2026',
        posts: 3,
        reach: 3521,
        followers: 4290,
        engagement: 7,
      },
    ],
    hasAnyData: true,
    ...overrides,
  };
}

const base = {
  clientName: 'Padaria Central',
  month: '2026-09',
  timeZone: 'America/Sao_Paulo',
  primaryColor: '#B45309',
  logoDataUri: null,
  agencyName: 'Recjota',
  generatedAt: new Date('2026-10-01T09:00:00Z'),
  thumbnails: new Map<string, string>(),
};

function text(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

describe('página do relatório mensal', () => {
  it('mostra "indisponível" em vez de zero, a cor do cliente e o mês por extenso (ReportsTest::test_html_do_relatorio_mostra_indisponivel_em_vez_de_zero)', () => {
    const page = buildMonthlyReportPage({ ...base, summary: summary() });
    expect(page.html).toContain('Padaria Central');
    expect(page.html).toContain('#B45309');
    expect(page.html).toContain('Post campeão do mês');
    expect(page.html).toContain('indisponível');
    expect(page.html).toContain('Setembro de 2026');
    expect(page.title).toBe('Relatório setembro/2026 — Padaria Central');
    expect(page.html).toContain('<title>Relatório setembro/2026 — Padaria Central</title>');
    expect(page.html).toContain('lang="pt-BR"');
    expect(page.html).toContain('@page { size: A4; margin: 22mm 18mm; }');
  });

  it('seções, ordem, KPIs e comparativo como no Blade (METRICAS-143 a METRICAS-150, METRICAS-228, METRICAS-261)', () => {
    const plain = text(buildMonthlyReportPage({ ...base, summary: summary() }).html);
    const order = [
      'Padaria Central',
      'Resultados no Instagram · Setembro de 2026',
      'Visão geral do mês',
      'Seguidores 4.290 +290 no mês',
      'Alcance 3.521 +17,4% vs. mês anterior',
      'Impressões indisponível soma dos dias com dado',
      'Engajamento médio 7,0% 2 de 3 posts medidos',
      'Comparativo com o mês anterior',
      'Indicador Ago/2026 Set/2026',
      'Posts publicados 0 3',
      'Alcance indisponível 3.521',
      'Seguidores no fim do mês indisponível 4.290',
      'Visitas ao perfil indisponível 145',
      'Cliques no site indisponível indisponível',
      'Engajamento médio indisponível 7,0%',
      'Melhores posts do mês',
      'Data Post Alcance Curtidas Coment. Salvos Engaj.',
      '17/09/2026 Post campeão do mês Imagem no feed · @padaria_central 1.500 150 15 15 12,0%',
      'Alcance semana a semana',
      'Semana Alcance Seguidores no fim',
      '01/09 a 07/09 618 4.060',
      '29/09 a 30/09 257 4.290',
    ];
    let cursor = 0;
    for (const piece of order) {
      const at = plain.indexOf(piece, cursor);
      expect(at, piece).toBeGreaterThanOrEqual(cursor);
      cursor = at + piece.length;
    }
    // Sem o mês anterior na lista de meses: "Mês anterior", "MM/AAAA" e o número de posts "indisponível".
    const noMonths = text(
      buildMonthlyReportPage({ ...base, summary: summary({ months: [] }) }).html,
    );
    expect(noMonths).toContain('Indicador Mês anterior 09/2026');
    expect(noMonths).toContain('Posts publicados indisponível 3');
  });

  it('variações negativas em vermelho e sem base; sem post medido, a frase do Blade (METRICAS-146, METRICAS-149)', () => {
    const html = buildMonthlyReportPage({
      ...base,
      summary: summary({
        followersStart: 4300,
        followersEnd: 4290,
        previousReach: null,
        topPosts: [],
      }),
    }).html;
    expect(html).toContain('<span class="down">-10</span> no mês');
    expect(text(html)).toContain('3.521 sem base de comparação');
    expect(text(html)).toContain('Nenhum post publicado neste mês teve métricas coletadas.');
    const unknown = text(
      buildMonthlyReportPage({ ...base, summary: summary({ followersStart: null }) }).html,
    );
    expect(unknown).toContain('variação indisponível');
  });

  it('mês sem dado: cabeçalho e rodapé ficam, o corpo é só o parágrafo (METRICAS-145)', () => {
    const page = buildMonthlyReportPage({
      ...base,
      summary: summary({ hasAnyData: false, topPosts: [], daily: [] }),
    });
    expect(text(page.html)).toContain(
      'Não há métricas coletadas para este mês. A coleta diária começa no dia seguinte à conexão da conta do Instagram.',
    );
    expect(page.html).not.toContain('Visão geral do mês');
    expect(page.html).toContain('Resultados no Instagram · Setembro de 2026');
    expect(page.footerHtml).toContain('Relatório gerado por Recjota em 01/10/2026 06:00');
  });

  it('rodapé: agência, data e hora no fuso do cliente e a frase do "Indisponível" (METRICAS-144)', () => {
    const page = buildMonthlyReportPage({ ...base, summary: summary() });
    expect(page.footerHtml).toContain(
      'Relatório gerado por Recjota em 01/10/2026 06:00 · Dados fornecidos pela API do Instagram. "Indisponível" = a plataforma não informou o dado.',
    );
  });

  it('logo do cliente em data: com o nome no alt; sem logo (ou com algo que não é data:image), o nome da agência na cor (METRICAS-143, METRICAS-053, METRICAS-231)', () => {
    const logo = 'data:image/png;base64,iVBORw0KGgo=';
    const withLogo = buildMonthlyReportPage({
      ...base,
      logoDataUri: logo,
      summary: summary(),
    }).html;
    expect(withLogo).toContain(`<img src="${logo}" alt="Padaria Central" class="logo">`);
    expect(withLogo).not.toContain('class="agency"');
    for (const bad of [
      null,
      'http://exemplo.test/logo.png',
      'data:text/html;base64,PHNjcmlwdD4=',
    ]) {
      const html = buildMonthlyReportPage({ ...base, logoDataUri: bad, summary: summary() }).html;
      expect(html).toContain('<div class="agency">Recjota</div>');
      expect(html).not.toContain('exemplo.test');
    }
  });

  it('texto do usuário e da API escapado e limpo: <script>, <img src="http://…">, aspas e NUL não viram HTML; nenhum endereço de rede na página (METRICAS-299)', () => {
    const hostile = '<script>alert(1)</script><img src="http://exemplo.test/x.png">\u0000fim';
    const html = buildMonthlyReportPage({
      ...base,
      clientName: `Cliente "${hostile}`,
      agencyName: `Agência <b>${hostile}</b>`,
      summary: summary({
        topPosts: [{ ...firstPost(), caption: hostile, accountHandle: `@${hostile}` }],
      }),
    }).html;
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src="http');
    expect(html).not.toContain('\u0000');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('Cliente &quot;&lt;script&gt;');
    expect(html).not.toMatch(/(?:src|href)="https?:/);
    expect(html).toContain(
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">',
    );
    expect(escapeHtml(`<a href='x'>&</a>`)).toBe('&lt;a href=&#39;x&#39;&gt;&amp;&lt;/a&gt;');
  });

  it('legenda até 80 de largura ou "Sem legenda"; miniatura só em data: (METRICAS-149)', () => {
    const long = 'a'.repeat(120);
    const thumb = 'data:image/webp;base64,UklGRg==';
    const html = buildMonthlyReportPage({
      ...base,
      thumbnails: new Map([['01J00000000000000000000001', thumb]]),
      summary: summary({ topPosts: [{ ...firstPost(), caption: long }] }),
    }).html;
    expect(html).toContain(`${'a'.repeat(80)}...`);
    expect(html).not.toContain('a'.repeat(81));
    expect(html).toContain(`<img src="${thumb}" alt="" class="thumb">`);
    for (const empty of [null, '', '0']) {
      const blank = buildMonthlyReportPage({
        ...base,
        summary: summary({ topPosts: [{ ...firstPost(), caption: empty }] }),
      }).html;
      expect(blank).toContain('Sem legenda');
    }
  });

  it('cor do cliente: a exata no filete; título e nome da agência com 4,5:1 no papel; linha do gráfico com 3:1 (WCAG; chartLineColors)', () => {
    const html = buildMonthlyReportPage({
      ...base,
      primaryColor: '#FEFEFE',
      summary: summary(),
    }).html;
    expect(html).toContain('border-bottom: 3px solid #FEFEFE');
    const ink = /h1 \{ font-size: 20px; margin: 0; color: (#[0-9A-Fa-f]{6})/.exec(html)?.[1] ?? '';
    expect(contrastRatio(ink, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    const stroke = /stroke="(#[0-9A-Fa-f]{6})"/.exec(html)?.[1] ?? '';
    expect(contrastRatio(stroke, '#FFFFFF')).toBeGreaterThanOrEqual(3);
    expect(html).toContain('<title>Alcance por dia</title>');
  });
});
