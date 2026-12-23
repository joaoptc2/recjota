import { Download } from 'lucide-react';
import { QUOTE_SCREEN_MESSAGES as M } from '@/shared/rules/commercial/quote-screens';
import { formatBrl } from '@/shared/rules/money';

export interface QuoteSummaryPlanLine {
  label: string;
  amountCents: number;
  due: string;
}

/**
 * O topo do orçamento para o cliente (ESPEC-FASES-2-4, G.2.5 itens 1 e 2; passo C11a): título em
 * Inter Tight, o **Total** em destaque (tinta, nunca o vermelho), o fee mensal, o plano de
 * pagamento, o código curto do documento em mono e o "Baixar PDF" — ou, com o PDF ainda em
 * preparo, o aviso de quando ele fica pronto. O mesmo na página pública e no portal.
 */
export function QuoteSummary({
  eyebrow,
  title,
  totalOnceCents,
  totalMonthlyCents,
  monthlyDueDay,
  plan,
  documentCode,
  pdf,
  headingLevel = 1,
}: {
  /** Só no portal: na página pública o cabeçalho em mono vai no `PublicShell`. */
  eyebrow?: string;
  title: string;
  totalOnceCents: number;
  totalMonthlyCents: number;
  monthlyDueDay: number | null;
  plan: readonly QuoteSummaryPlanLine[];
  documentCode: string | null;
  pdf: { href: string; ready: boolean } | null;
  headingLevel?: 1 | 2;
}) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  return (
    <section aria-labelledby="orcamento-titulo" data-testid="quote-summary">
      {eyebrow !== undefined && <p className="eyebrow mb-2 [overflow-wrap:anywhere]">{eyebrow}</p>}
      <Heading
        id="orcamento-titulo"
        className="font-display text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-3xl"
      >
        {title}
      </Heading>
      <div className="card mt-4 p-5" data-testid="quote-total">
        <p className="eyebrow">{M.totalLabel}</p>
        <p className="mt-1 font-display text-3xl font-semibold tracking-tight text-slate-950 dark:text-slate-50">
          {formatBrl(totalOnceCents)}
        </p>
        {totalMonthlyCents > 0 && (
          <p className="mt-1 text-base font-medium text-slate-800 dark:text-slate-200">
            {M.monthlyLabel(formatBrl(totalMonthlyCents))}
          </p>
        )}
        {totalMonthlyCents > 0 && monthlyDueDay !== null && (
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {M.monthlyDueDay(monthlyDueDay)}
          </p>
        )}
        {plan.length > 0 && (
          <div className="mt-4 border-t border-slate-200 pt-3 dark:border-slate-800">
            <h3 className="text-sm font-semibold">{M.planTitle}</h3>
            <ul className="mt-2 space-y-1.5 text-sm" data-testid="quote-plan">
              {plan.map((line, index) => (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: parcelas na ordem do documento
                  key={index}
                  className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {line.label}{' '}
                    <span className="text-slate-600 dark:text-slate-400">· {line.due}</span>
                  </span>
                  <span className="shrink-0 font-medium tabular-nums">
                    {formatBrl(line.amountCents)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        {documentCode !== null && (
          <p
            className="font-mono text-xs tracking-wide text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300"
            data-testid="quote-code"
          >
            {M.documentCode(documentCode)}
          </p>
        )}
        {pdf !== null &&
          (pdf.ready ? (
            <a
              href={pdf.href}
              className="btn-secondary min-h-11"
              data-testid="quote-pdf"
              rel="noopener"
            >
              <Download aria-hidden="true" size={16} strokeWidth={1.7} />
              {M.pdf}
            </a>
          ) : (
            <p
              className="text-sm text-slate-700 dark:text-slate-300"
              data-testid="quote-pdf-preparing"
            >
              {M.pdfPreparing}
            </p>
          ))}
      </div>
    </section>
  );
}
