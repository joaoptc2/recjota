import { Download, LoaderCircle } from 'lucide-react';
import { cn } from '@/components/ui/cn';
import { EmptyState } from '@/components/ui/display';
import type { ReportListView } from '@/shared/report-view';
import { REPORT_MESSAGES } from '@/shared/rules/reports';

/**
 * A lista "Relatórios em PDF" (`metrics-dashboard.blade.php`, METRICAS-138, METRICAS-139,
 * TELAS-155): um item por mês com "{Mês/AAAA}", "gerado {dd/mm/aaaa HH:mm}" no fuso do cliente
 * (e a situação do envio) e "Baixar PDF"; na agência, também o "Gerando…" e a falha com a
 * mensagem. Texto longo quebra (390 px sem rolagem lateral). Tudo chega formatado do servidor.
 */
export function ReportList({ list, emptyText }: { list: ReportListView; emptyText: string }) {
  if (list.items.length === 0) {
    return (
      <div data-testid="report-empty">
        <EmptyState title={REPORT_MESSAGES.emptyTitle}>{emptyText}</EmptyState>
      </div>
    );
  }
  return (
    <ul data-testid="report-list">
      {list.items.map((item) => (
        <li
          key={item.month}
          className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 last:border-0 dark:border-slate-800"
          data-testid="report-item"
          data-state={item.state}
          data-month={item.month}
        >
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <p className="text-sm font-medium">{item.label}</p>
            <p
              className={cn(
                'flex items-start gap-1 text-xs',
                item.state === 'failed'
                  ? 'text-rose-700 dark:text-rose-300'
                  : 'text-slate-600 dark:text-slate-400',
              )}
              data-testid="report-detail"
            >
              {item.state === 'generating' && (
                <LoaderCircle
                  aria-hidden="true"
                  size={14}
                  className="mt-px shrink-0 animate-spin motion-reduce:animate-none"
                />
              )}
              <span className="min-w-0">{item.detail}</span>
            </p>
          </div>
          {item.downloadHref !== null && (
            <a
              href={item.downloadHref}
              className="btn-secondary shrink-0 px-3 py-1.5 text-xs"
              data-testid="report-download"
              download
            >
              <Download aria-hidden="true" size={14} />
              {REPORT_MESSAGES.download}
              <span className="sr-only"> de {item.label}</span>
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}
