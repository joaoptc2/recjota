import type { CSSProperties } from 'react';
import type { MetricsChartView } from '@/shared/metrics-view';

/**
 * Gráfico de linha do painel de métricas (METRICAS-133, METRICAS-134): SVG `viewBox 0 0 100
 * 100` sem preservar a proporção, linha de base em y = 95, uma polilinha por trecho contínuo
 * (dia sem dado é um buraco, não uma queda a zero). Acessível: `role="img"` com `<title>` e
 * descrição; os valores de cada dia ficam legíveis sem o gráfico, na tabela de "Ver os valores
 * por dia" (dia sem dado = "indisponível"). A linha troca de cor com o tema (variáveis CSS
 * `--linha-grafico`/`--linha-grafico-escuro`), cada uma com 3:1 contra o cartão daquele tema
 * (WCAG 1.4.11; ARQUITETURA §27). Sem biblioteca de gráficos.
 */
export function MetricChart({
  chart,
  testId,
  daysNote,
}: {
  chart: MetricsChartView;
  testId: string;
  /** Nota sobre os dias (agência: dias UTC); `null` no portal. */
  daysNote: string | null;
}) {
  const titleId = `${testId}-titulo`;
  const descriptionId = `${testId}-descricao`;
  return (
    <section
      className="card min-w-0 p-4"
      aria-labelledby={`${testId}-cabecalho`}
      data-testid={testId}
    >
      <h2 id={`${testId}-cabecalho`} className="text-sm font-semibold">
        {chart.title}
      </h2>
      {chart.segments.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">{chart.emptyText}</p>
      ) : (
        <>
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="mt-3 h-32 w-full"
            role="img"
            aria-labelledby={`${titleId} ${descriptionId}`}
            style={
              {
                '--linha-grafico': chart.color.light,
                '--linha-grafico-escuro': chart.color.dark,
              } as CSSProperties
            }
          >
            <title id={titleId}>{chart.label}</title>
            <desc id={descriptionId}>
              {`De ${chart.startLabel} a ${chart.endLabel}. Os valores de cada dia estão na tabela logo abaixo.`}
            </desc>
            <line
              x1="0"
              y1="95"
              x2="100"
              y2="95"
              stroke="currentColor"
              strokeOpacity="0.15"
              strokeWidth="0.5"
            />
            {chart.segments.map((points) => (
              <polyline
                key={points}
                points={points}
                fill="none"
                stroke={chart.color.light}
                className="stroke-(--linha-grafico) dark:stroke-(--linha-grafico-escuro)"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          <p className="mt-1 flex justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>{chart.startLabel}</span>
            <span>{chart.endLabel}</span>
          </p>
        </>
      )}
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer rounded text-xs font-medium text-slate-600 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-brand-600 dark:text-slate-300 dark:hover:text-white">
          Ver os valores por dia
        </summary>
        <div className="mt-2">
          {daysNote !== null && (
            <p className="mb-1 text-xs text-slate-500 dark:text-slate-400">{daysNote}</p>
          )}
          <table className="w-full text-xs">
            <caption className="sr-only">{chart.label}</caption>
            <thead className="text-left text-slate-500 dark:text-slate-400">
              <tr>
                <th scope="col" className="py-1 font-medium">
                  Dia
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  {chart.valueLabel}
                </th>
              </tr>
            </thead>
            <tbody>
              {chart.points.map((point) => (
                <tr key={point.day} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="py-1">{point.day}</td>
                  <td className="py-1 text-right">{point.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
