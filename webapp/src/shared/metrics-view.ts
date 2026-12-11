import type { AgencyReportsSectionView, PortalReportsSectionView } from './report-view';
import type { MetricsPeriod, MetricTone } from './rules/metrics';

/**
 * O que as telas de relatórios recebem (código puro: servidor e navegador). Todo texto já vem
 * formatado do servidor ("4.290", "+280 no período", "indisponível"); a tela só apresenta.
 * Valor nulo num indicador aparece como "indisponível", nunca como zero.
 */

export interface MetricsStatView {
  label: string;
  /** `null` = "indisponível" (o `Stat` mostra o texto e o tom neutro). */
  value: string | null;
  hint: string;
  tone: MetricTone;
}

export interface MetricsChartPoint {
  /** Dia da métrica ('dd/mm/aaaa'): o dia UTC da coleta, como no Laravel. */
  day: string;
  value: string;
}

export interface MetricsChartView {
  title: string;
  /** Rótulo acessível do SVG ("Alcance por dia"). */
  label: string;
  /**
   * Cor da linha (#RGB/#RRGGBB, sempre validada) em cada tema, já com 3:1 contra o fundo do
   * cartão (WCAG 1.4.11; `chartLineColors`).
   */
  color: { light: string; dark: string };
  /** Polilinhas "x,y x,y …" (um segmento por trecho contínuo). */
  segments: string[];
  /** Texto sem dado ("Alcance diário indisponível neste período."). */
  emptyText: string;
  startLabel: string;
  endLabel: string;
  /** Cabeçalho da coluna de valores na tabela ("Alcance", "Seguidores"). */
  valueLabel: string;
  /** Os valores por dia, legíveis sem o gráfico. */
  points: MetricsChartPoint[];
}

export interface MetricsTopPostView {
  key: string;
  caption: string;
  /** "dd/mm/aaaa · {tipo}". */
  meta: string;
  /** Só https do instagram.com. */
  permalink: string | null;
  thumbUrl: string | null;
  thumbAlt: string;
  reach: string;
  engagement: string;
}

export interface MetricsMonthView {
  month: string;
  label: string;
  posts: number;
  reach: string;
  followers: string;
  engagement: string;
}

export interface MetricsPeriodLink {
  value: MetricsPeriod;
  label: string;
  href: string;
  current: boolean;
}

export interface MetricsDashboardView {
  mode: 'agency' | 'portal';
  clientUlid: string;
  clientName: string;
  period: MetricsPeriod;
  periods: MetricsPeriodLink[];
  /** "24/08/2026 a 22/09/2026". */
  rangeLabel: string;
  /** Agência: "fuso America/Sao_Paulo"; portal: "horário de Brasília" (nada técnico). */
  timezoneLabel: string;
  /** "Exportar CSV" (só na agência). */
  csvHref: string | null;
  /** Nota da tabela de valores por dia: na agência, que os dias são UTC; no portal, nada. */
  daysNote: string | null;
  hasAnyData: boolean;
  stats: MetricsStatView[];
  reachChart: MetricsChartView;
  followersChart: MetricsChartView;
  topPosts: MetricsTopPostView[];
  months: MetricsMonthView[];
}

export interface ReportsClientOption {
  ulid: string;
  name: string;
}

export interface AgencyReportsPage {
  kind: 'page';
  clientOptions: ReportsClientOption[];
  dashboard: MetricsDashboardView;
  /** "Relatórios em PDF": "Mês do PDF" + "Gerar PDF" e a lista (passo D2). */
  pdfs: AgencyReportsSectionView;
}

export interface PortalReportsPage {
  /** `null`: usuário sem cliente vinculado ("Nenhum perfil vinculado à sua conta"). */
  dashboard: MetricsDashboardView | null;
  clientOptions: ReportsClientOption[];
  /** Os PDFs do cliente escolhido (só baixar), ou `null` sem cliente vinculado. */
  pdfs: PortalReportsSectionView | null;
}

function withQuery(path: string, params: Record<string, string | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== '') {
      search.set(key, value);
    }
  }
  const query = search.toString();
  return query === '' ? path : `${path}?${query}`;
}

/** Endereços das telas de relatórios (o período padrão, 30, fica fora da URL). */
export const REPORT_ROUTES = Object.freeze({
  agency: (query: { cliente?: string | null; periodo?: MetricsPeriod | null } = {}) =>
    withQuery('/painel/relatorios', {
      cliente: query.cliente,
      periodo: query.periodo === '30' ? null : query.periodo,
    }),
  portal: (query: { cliente?: string | null; periodo?: MetricsPeriod | null } = {}) =>
    withQuery('/portal/relatorios', {
      cliente: query.cliente,
      periodo: query.periodo === '30' ? null : query.periodo,
    }),
  /** CSV do cliente (route handler; `dias` e `mes` do período do painel). */
  csv: (clientUlid: string, params: { dias: string; mes?: string }) =>
    withQuery(`/painel/relatorios/${encodeURIComponent(clientUlid)}/exportar.csv`, params),
});
