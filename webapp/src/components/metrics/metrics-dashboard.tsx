import { Download } from 'lucide-react';
import { Card, EmptyState, Stat } from '@/components/ui/display';
import type { MetricsDashboardView } from '@/shared/metrics-view';
import { METRICS_MESSAGES } from '@/shared/rules/metrics';
import { MetricChart } from './metric-chart';
import { PeriodNav } from './period-nav';
import { TopPostThumb } from './top-post-thumb';

/**
 * Painel de métricas de um cliente (`livewire/reports/metrics-dashboard.blade.php`,
 * METRICAS-124 a METRICAS-137): período, indicadores, gráficos de alcance e seguidores,
 * melhores posts e mês a mês. Serve à agência (com "Exportar CSV" e o texto da coleta às
 * 04:10 UTC) e ao portal (enxuto, sem nada técnico). Tudo chega formatado do servidor; valor
 * ausente aparece como "indisponível", nunca zero. Nada aqui leva `key`: o período e o
 * seletor continuam montados na troca e o foco fica onde estava.
 */
export function MetricsDashboard({ view }: { view: MetricsDashboardView }) {
  const agency = view.mode === 'agency';
  return (
    <div data-testid="metrics-dashboard" data-mode={view.mode}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <PeriodNav periods={view.periods} />
          <p className="text-xs text-slate-500 dark:text-slate-400" data-testid="metrics-range">
            {view.rangeLabel} · {view.timezoneLabel}
          </p>
        </div>
        {view.csvHref !== null && (
          <a
            href={view.csvHref}
            className="btn-secondary px-3 py-1.5 text-xs"
            data-testid="metrics-csv"
            download
          >
            <Download aria-hidden="true" size={14} />
            Exportar CSV
          </a>
        )}
      </div>

      {!view.hasAnyData ? (
        <Card className="mt-4" data-testid="metrics-empty">
          <EmptyState title={METRICS_MESSAGES.emptyTitle}>
            {agency ? METRICS_MESSAGES.emptyAgency : METRICS_MESSAGES.emptyPortal}
          </EmptyState>
        </Card>
      ) : (
        <>
          <div
            className="mt-4 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4"
            data-testid="metrics-stats"
          >
            {view.stats.map((stat) => (
              <Stat
                key={stat.label}
                label={stat.label}
                value={stat.value}
                hint={stat.hint}
                tone={stat.tone}
                className="min-w-0 [overflow-wrap:anywhere]"
              />
            ))}
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <MetricChart chart={view.reachChart} testId="metrics-reach" daysNote={view.daysNote} />
            <MetricChart
              chart={view.followersChart}
              testId="metrics-followers"
              daysNote={view.daysNote}
            />
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <section
              className="card min-w-0"
              aria-labelledby="melhores-posts"
              data-testid="metrics-top-posts"
            >
              <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <h2 id="melhores-posts" className="text-sm font-semibold">
                  Melhores posts do período
                </h2>
              </header>
              {view.topPosts.length === 0 ? (
                <EmptyState title={METRICS_MESSAGES.topPostsEmptyTitle}>
                  {METRICS_MESSAGES.topPostsEmptyHint}
                </EmptyState>
              ) : (
                <ol>
                  {view.topPosts.map((post) => (
                    <li
                      key={post.key}
                      className="flex items-center gap-3 border-b border-slate-100 px-4 py-3 last:border-0 dark:border-slate-800"
                      data-testid="metrics-top-post"
                    >
                      <TopPostThumb url={post.thumbUrl} alt={post.thumbAlt} />
                      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        <p className="text-sm font-medium">{post.caption}</p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {post.meta}
                          {post.permalink !== null && (
                            <>
                              {' · '}
                              <a
                                href={post.permalink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="underline hover:text-slate-700 dark:hover:text-slate-200"
                              >
                                ver no Instagram
                              </a>
                            </>
                          )}
                        </p>
                      </div>
                      <dl className="grid shrink-0 grid-cols-[auto_auto] gap-x-3 text-right text-xs">
                        <dt className="text-slate-500 dark:text-slate-400">alcance</dt>
                        <dd className="font-medium">{post.reach}</dd>
                        <dt className="text-slate-500 dark:text-slate-400">engaj.</dt>
                        <dd className="font-medium">{post.engagement}</dd>
                      </dl>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <section
              className="card @container min-w-0"
              aria-labelledby="mes-a-mes"
              data-testid="metrics-months"
            >
              <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <h2 id="mes-a-mes" className="text-sm font-semibold">
                  Mês a mês
                </h2>
              </header>
              {/* Cartão estreito (celular, coluna do portal): um bloco por mês — a tabela de 5
                  colunas obrigaria a rolar de lado. A troca segue a largura do cartão
                  (container query), não a da janela. */}
              <ul className="divide-y divide-slate-100 @lg:hidden dark:divide-slate-800">
                {view.months.map((month) => (
                  <li key={month.month} className="px-4 py-3">
                    <p className="text-sm font-medium">{month.label}</p>
                    <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">Posts</dt>
                        <dd>{month.posts}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">Alcance</dt>
                        <dd>{month.reach}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">Seguidores</dt>
                        <dd>{month.followers}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">Engaj.</dt>
                        <dd>{month.engagement}</dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
              <table className="hidden w-full text-sm @lg:table">
                <caption className="sr-only">Mês a mês</caption>
                <thead className="text-left text-xs text-slate-500 dark:text-slate-400">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">
                      Mês
                    </th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">
                      Posts
                    </th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">
                      Alcance
                    </th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">
                      Seguidores
                    </th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">
                      Engaj.
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {view.months.map((month) => (
                    <tr
                      key={month.month}
                      className="border-t border-slate-100 dark:border-slate-800"
                    >
                      <th scope="row" className="px-4 py-2 text-left font-normal">
                        {month.label}
                      </th>
                      <td className="px-2 py-2 text-right">{month.posts}</td>
                      <td className="px-2 py-2 text-right">{month.reach}</td>
                      <td className="px-2 py-2 text-right">{month.followers}</td>
                      <td className="px-4 py-2 text-right">{month.engagement}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
