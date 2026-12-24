import 'server-only';
import { PostType } from '@/shared/enums';
import { chartLineColors, contrastRatio, graphicColorOn } from '@/shared/rules/color';
import { formatDateTimeIn, formatIn } from '@/shared/rules/datetime';
import {
  addMonths,
  followersDelta,
  formatMetricNumber,
  formatMetricPercent,
  phpNumberFormat,
  polyline,
  reachChangePercent,
} from '@/shared/rules/metrics';
import {
  REPORT_UNAVAILABLE,
  reportLongMonthLabel,
  reportTitleMonth,
  weeklyReach,
} from '@/shared/rules/reports';
import { cleanSingleLineText, limitText } from '@/shared/rules/text';
import type { MetricsSummary } from '../metrics/summary';

/**
 * A página do relatório mensal (`resources/views/reports/monthly.blade.php`, METRICAS-142 a
 * METRICAS-150): textos, seções, ordem e formatação do Blade, montada no servidor como texto.
 * Todo texto do usuário ou da API (nome do cliente e da agência, legenda, "@conta") passa pela
 * limpeza (sem controles nem NUL) e é escapado — uma legenda com `<script>` ou
 * `<img src="http://…">` sai como texto, e a página não tem script nem rede (CSP na própria
 * página e o renderizador bloqueia tudo). A cor do cliente já chega validada
 * (`resolvePrimaryColor`, só hex, METRICAS-299).
 *
 * Diferenças visuais aceitas (ARQUITETURA §28): fonte Noto Sans (a da imagem Docker; o Dompdf
 * usava DejaVu Sans, que também serve fora da imagem), o rodapé no `footerTemplate` do Chromium
 * em cinza `#6b7280` (o `#9ca3af` do Blade ficava em 2,5:1 no papel), o título e o nome da
 * agência na cor do cliente escurecida até 4,5:1 quando ela é clara demais (o filete continua na
 * cor exata), e dois acréscimos que não mudam texto nem ordem: a linha "Alcance por dia" em SVG
 * no "Alcance semana a semana" e a miniatura da primeira mídia na célula do post.
 */

export interface MonthlyReportPageData {
  clientName: string;
  /** 'AAAA-MM'. */
  month: string;
  timeZone: string;
  summary: MetricsSummary;
  /** Já validada (`resolvePrimaryColor`). */
  primaryColor: string;
  /** `data:image/...;base64,...` do logo, ou `null` (cai no nome da agência, METRICAS-231). */
  logoDataUri: string | null;
  agencyName: string;
  generatedAt: Date;
  /** Miniatura (`data:`) da primeira mídia de cada post do ranking, pelo ULID do post. */
  thumbnails: ReadonlyMap<string, string>;
}

export interface MonthlyReportPage {
  html: string;
  footerHtml: string;
  title: string;
}

/** Escapa texto para o HTML (conteúdo e atributo entre aspas duplas). */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Texto de uma linha vindo do usuário ou da API: sem controles (NUL incluso), escapado. */
function text(value: string | null | undefined): string {
  return escapeHtml(cleanSingleLineText(value ?? '').trim());
}

const DATA_IMAGE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;

/** Só `data:image/...;base64` passa para o `src` (nenhuma URL de rede chega à página). */
function safeImageSrc(value: string | null | undefined): string | null {
  return value !== null && value !== undefined && DATA_IMAGE.test(value) ? value : null;
}

const WHITE = '#FFFFFF';

/** A cor de texto do cliente com 4,5:1 sobre o papel (a própria cor quando já passa). */
function inkOn(primary: string): string {
  return contrastRatio(primary, WHITE) >= 4.5 ? primary : graphicColorOn(primary, WHITE, 4.5);
}

const FONT_STACK = `'Noto Sans', 'DejaVu Sans', 'Liberation Sans', Arial, sans-serif`;

function kpi(label: string, value: string, hint: string): string {
  return `<td class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="hint">${hint}</div></td>`;
}

function signedTone(value: number): string {
  return value >= 0 ? 'up' : 'down';
}

function reachChart(summary: MetricsSummary, color: string): string {
  const segments = polyline(summary.daily.map((point) => point.reach));
  if (segments.length === 0) {
    return '';
  }
  const lines = segments
    .map(
      (points) =>
        `<polyline fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" points="${points}"/>`,
    )
    .join('');
  return `<figure class="chart"><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Alcance por dia" width="100%" height="70"><title>Alcance por dia</title>${lines}</svg><figcaption class="muted">Alcance por dia</figcaption></figure>`;
}

/** Monta a página e o rodapé do PDF. Função pura: os dados chegam prontos. */
export function buildMonthlyReportPage(data: MonthlyReportPageData): MonthlyReportPage {
  const { summary, month, timeZone } = data;
  const primary = data.primaryColor;
  const ink = inkOn(primary);
  const line = chartLineColors(primary).light;
  const client = text(data.clientName);
  const agency = text(data.agencyName);
  const title = `Relatório ${reportTitleMonth(month)} — ${cleanSingleLineText(data.clientName).trim()}`;
  const logo = safeImageSrc(data.logoDataUri);

  const header = `<div class="header"><table><tr><td><h1>${client}</h1><div class="muted">Resultados no Instagram · ${reportLongMonthLabel(month)}</div></td><td class="brand">${
    logo !== null
      ? `<img src="${logo}" alt="${client}" class="logo">`
      : `<div class="agency">${agency}</div>`
  }</td></tr></table></div>`;

  let body: string;
  if (!summary.hasAnyData) {
    body =
      '<p>Não há métricas coletadas para este mês. A coleta diária começa no dia seguinte à conexão da conta do Instagram.</p>';
  } else {
    const delta = followersDelta(summary.followersStart, summary.followersEnd);
    const reachChange = reachChangePercent(summary.reach, summary.previousReach);
    const previousMonth = summary.months.find((item) => item.month === addMonths(month, -1));
    const currentMonth = summary.months.find((item) => item.month === month);
    const kpis = [
      kpi(
        'Seguidores',
        formatMetricNumber(summary.followersEnd),
        delta === null
          ? 'variação indisponível'
          : `<span class="${signedTone(delta)}">${delta >= 0 ? '+' : ''}${phpNumberFormat(delta, 0)}</span> no mês`,
      ),
      kpi(
        'Alcance',
        formatMetricNumber(summary.reach),
        reachChange === null
          ? 'sem base de comparação'
          : `<span class="${signedTone(reachChange)}">${formatMetricPercent(reachChange, true)}</span> vs. mês anterior`,
      ),
      kpi('Impressões', formatMetricNumber(summary.impressions), 'soma dos dias com dado'),
      kpi(
        'Engajamento médio',
        formatMetricPercent(summary.engagementRate),
        `${summary.postsMeasured} de ${summary.postsPublished} posts medidos`,
      ),
    ].join('');

    const row = (label: string, before: string, now: string) =>
      `<tr><td>${label}</td><td class="num">${before}</td><td class="num">${now}</td></tr>`;
    const comparison = `<table class="data"><thead><tr><th>Indicador</th><th class="num">${
      previousMonth?.label ?? 'Mês anterior'
    }</th><th class="num">${currentMonth?.label ?? `${month.slice(5, 7)}/${month.slice(0, 4)}`}</th></tr></thead><tbody>${[
      row(
        'Posts publicados',
        previousMonth === undefined ? REPORT_UNAVAILABLE : String(previousMonth.posts),
        String(summary.postsPublished),
      ),
      row(
        'Alcance',
        formatMetricNumber(previousMonth?.reach ?? null),
        formatMetricNumber(summary.reach),
      ),
      row(
        'Seguidores no fim do mês',
        formatMetricNumber(previousMonth?.followers ?? null),
        formatMetricNumber(summary.followersEnd),
      ),
      row('Visitas ao perfil', REPORT_UNAVAILABLE, formatMetricNumber(summary.profileViews)),
      row('Cliques no site', REPORT_UNAVAILABLE, formatMetricNumber(summary.websiteClicks)),
      row(
        'Engajamento médio',
        formatMetricPercent(previousMonth?.engagement ?? null),
        formatMetricPercent(summary.engagementRate),
      ),
    ].join('')}</tbody></table>`;

    const posts =
      summary.topPosts.length === 0
        ? '<p class="muted">Nenhum post publicado neste mês teve métricas coletadas.</p>'
        : `<table class="data"><thead><tr><th>Data</th><th>Post</th><th class="num">Alcance</th><th class="num">Curtidas</th><th class="num">Coment.</th><th class="num">Salvos</th><th class="num">Engaj.</th></tr></thead><tbody>${summary.topPosts
            .map((post) => {
              const caption =
                post.caption === null || post.caption === '' || post.caption === '0'
                  ? 'Sem legenda'
                  : post.caption;
              const thumb = safeImageSrc(data.thumbnails.get(post.ulid));
              return `<tr><td>${formatIn(new Date(post.publishedAt), 'dd/MM/yyyy', timeZone)}</td><td class="post">${
                thumb === null ? '' : `<img src="${thumb}" alt="" class="thumb">`
              }${escapeHtml(limitText(cleanSingleLineText(caption), 80))}<br><span class="muted">${PostType.label(post.type)} · ${text(post.accountHandle)}</span></td><td class="num">${formatMetricNumber(post.reach)}</td><td class="num">${formatMetricNumber(post.likes)}</td><td class="num">${formatMetricNumber(post.comments)}</td><td class="num">${formatMetricNumber(post.saves)}</td><td class="num">${formatMetricPercent(post.engagementRate)}</td></tr>`;
            })
            .join('')}</tbody></table>`;

    const weeks = `<table class="data"><thead><tr><th>Semana</th><th class="num">Alcance</th><th class="num">Seguidores no fim</th></tr></thead><tbody>${weeklyReach(
      summary.daily,
    )
      .map(
        (week) =>
          `<tr><td>${week.label}</td><td class="num">${formatMetricNumber(week.reach)}</td><td class="num">${formatMetricNumber(week.followersEnd)}</td></tr>`,
      )
      .join('')}</tbody></table>`;

    body = `<h2>Visão geral do mês</h2><table class="kpis"><tr>${kpis}</tr></table><h2>Comparativo com o mês anterior</h2>${comparison}<h2>Melhores posts do mês</h2>${posts}<h2>Alcance semana a semana</h2>${reachChart(summary, line)}${weeks}`;
  }

  const style = `
@page { size: A4; margin: 22mm 18mm; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font-family: ${FONT_STACK}; font-size: 11px; color: #1f2937; line-height: 1.45; }
h1 { font-size: 20px; margin: 0; color: ${ink}; overflow-wrap: anywhere; }
h2 { font-size: 13px; margin: 18px 0 8px; padding-bottom: 4px; border-bottom: 2px solid ${primary}; break-after: avoid; }
.header { border-bottom: 3px solid ${primary}; padding-bottom: 10px; margin-bottom: 14px; }
.header table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.brand { width: 30%; padding-left: 12px; text-align: right; vertical-align: middle; }
.logo { height: 44px; max-width: 100%; object-fit: contain; }
.agency { font-weight: bold; color: ${ink}; font-size: 14px; overflow-wrap: anywhere; }
.muted { color: #6b7280; }
.kpis { width: 100%; border-collapse: separate; border-spacing: 6px 0; margin: 0 -6px; table-layout: fixed; }
.kpi { width: 25%; background: #f3f4f6; border-radius: 6px; padding: 10px; vertical-align: top; }
.kpi .label { font-size: 9px; text-transform: uppercase; letter-spacing: .04em; color: #6b7280; }
.kpi .value { font-size: 18px; font-weight: bold; margin-top: 2px; }
.kpi .hint { font-size: 9px; color: #6b7280; margin-top: 2px; }
table.data { width: 100%; border-collapse: collapse; }
table.data th { text-align: left; font-size: 9px; text-transform: uppercase; color: #6b7280; padding: 4px 6px; border-bottom: 1px solid #e5e7eb; }
table.data td { padding: 5px 6px; border-bottom: 1px solid #f3f4f6; vertical-align: top; }
table.data tr { break-inside: avoid; }
table.data td.num, table.data th.num { text-align: right; white-space: nowrap; }
td.post { overflow-wrap: anywhere; }
.thumb { width: 28px; height: 28px; object-fit: cover; border-radius: 4px; float: left; margin: 0 6px 2px 0; background: #e5e7eb; }
.chart { margin: 0 0 8px; }
.chart svg { display: block; background: #f9fafb; border-radius: 4px; }
.chart figcaption { font-size: 9px; margin-top: 2px; }
.up { color: #059669; } .down { color: #dc2626; }
`;

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${escapeHtml(title)}</title>
<style>${style}</style>
</head>
<body>
${header}
${body}
</body>
</html>`;

  const footerHtml = `<div style="width:100%;margin:0 18mm;font-family:${FONT_STACK.replaceAll("'", '&#39;')};font-size:9px;color:#6b7280;text-align:center;-webkit-print-color-adjust:exact;">Relatório gerado por ${agency} em ${formatDateTimeIn(data.generatedAt, timeZone)} · Dados fornecidos pela API do Instagram. "Indisponível" = a plataforma não informou o dado.</div>`;

  return { html, footerHtml, title };
}
