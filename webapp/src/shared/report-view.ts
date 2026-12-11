/**
 * O que a seção "Relatórios em PDF" recebe (código puro: servidor e navegador). Todo texto já
 * vem formatado do servidor ("Setembro/2026", "gerado 22/09/2026 15:00 · enviado por e-mail");
 * a tela só apresenta. Nada de caminho do disco: o download é pela rota com o ULID.
 */

export type ReportItemState = 'ready' | 'generating' | 'failed';

export interface ReportListItemView {
  /** 'AAAA-MM' (um item por mês). */
  month: string;
  /** "Setembro/2026". */
  label: string;
  state: ReportItemState;
  /** "gerado 22/09/2026 15:00 · enviado por e-mail", "Gerando…" ou a mensagem da falha. */
  detail: string;
  /** `/relatorios/{ulid}/baixar` quando há arquivo, senão `null`. */
  downloadHref: string | null;
  /** "48 KB" do arquivo atual (para o aviso de "gerado"), ou `null`. */
  sizeLabel: string | null;
}

export interface ReportListView {
  items: ReportListItemView[];
  /** Há geração em andamento (a tela confere de novo até acabar). */
  pending: boolean;
  /** Instante da leitura (ISO): a tela troca a lista só por uma mais nova. */
  asOf: string;
}

export interface ReportMonthOptionView {
  value: string;
  label: string;
}

export interface AgencyReportsSectionView {
  clientUlid: string;
  /** "Gerar PDF" só para quem pode (`create` na ReportPolicy). */
  canGenerate: boolean;
  monthOptions: ReportMonthOptionView[];
  list: ReportListView;
}

export interface PortalReportsSectionView {
  list: ReportListView;
  /** Texto do vazio (com ou sem a promessa do e-mail, conforme quem vê o recebe). */
  emptyText: string;
}

/** Endereços do PDF: download (painel e portal) e a lista que a agência confere. */
export const REPORT_PDF_ROUTES = Object.freeze({
  download: (reportUlid: string) => `/relatorios/${encodeURIComponent(reportUlid)}/baixar`,
  list: (clientUlid: string) => `/painel/relatorios/${encodeURIComponent(clientUlid)}/pdfs`,
});
