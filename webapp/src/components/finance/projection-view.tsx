import { cn } from '@/components/ui/cn';
import { FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import { formatCalendarDate } from '@/shared/finance-view';
import type { Projection } from '@/shared/rules/finance-cashflow';
import { formatBrl } from '@/shared/rules/money';
import { Money } from './finance-ui';

/**
 * A projeção por semana (ESPEC-FASES-2-4, H.5 e E7): entradas, saídas, imposto provisionado e o
 * saldo no fim de cada semana; semana negativa em REC RED **com o texto** "Saldo negativo". Os
 * vencidos ficam numa linha própria, fora da soma (a não ser que "Contar vencidos" esteja ligado).
 * O imposto provisionado leva o nome do regime (ESPEC-FASE-5, D-D8): "DAS" no Simples Nacional,
 * "Imposto" em outro regime.
 */
export function ProjectionView({
  projection,
  testId,
  taxLabel,
}: {
  projection: Projection;
  testId: string;
  taxLabel: 'DAS' | 'Imposto';
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid={testId}>
      <p className="text-sm text-slate-700 dark:text-slate-200">
        {T.startBalance}: <Money cents={projection.startBalanceCents} className="font-semibold" />
      </p>
      {(projection.overdue.receivableCents > 0 || projection.overdue.payableCents > 0) && (
        <p className="text-sm text-slate-700 dark:text-slate-200">
          {projection.overdue.counted ? 'Vencidos (contados na primeira semana)' : T.overdueOutside}
          : a receber <Money cents={projection.overdue.receivableCents} /> · a pagar{' '}
          <Money cents={projection.overdue.payableCents} />
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {projection.weeks.map((week) => (
          <li
            key={week.start}
            className={cn(
              'min-w-0 rounded-lg border px-4 py-3',
              week.negative
                ? 'border-brand-600 dark:border-brand-400'
                : 'border-slate-200 dark:border-slate-700',
            )}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-medium">
                {T.week} {formatCalendarDate(week.start).slice(0, 5)}–
                {formatCalendarDate(week.end).slice(0, 5)}
              </span>
              <span
                className={cn(
                  'text-sm font-semibold tabular-nums',
                  week.negative && 'text-brand-700 dark:text-brand-300',
                )}
              >
                {T.balance}: {formatBrl(week.endBalanceCents)}
                {week.negative && <span className="ml-1">· {T.negativeWeek}</span>}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600 tabular-nums dark:text-slate-300">
              {T.inflow} {formatBrl(week.inCents)} · {T.outflow} {formatBrl(week.outCents)}
              {week.taxCents > 0 ? ` · ${taxLabel} ${formatBrl(week.taxCents)}` : ''}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
