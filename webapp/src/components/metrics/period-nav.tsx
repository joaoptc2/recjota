'use client';

import NextLink, { useLinkStatus } from 'next/link';
import { useEffect, useState } from 'react';
import { cn } from '@/components/ui/cn';
import type { MetricsPeriodLink } from '@/shared/metrics-view';
import { METRICS_MESSAGES } from '@/shared/rules/metrics';

/** Avisa o pai quando a navegação deste link está pendente (`useLinkStatus` só vale dentro dele). */
function PendingReporter({ onChange }: { onChange: (pending: boolean) => void }) {
  const { pending } = useLinkStatus();
  useEffect(() => {
    onChange(pending);
  }, [pending, onChange]);
  return null;
}

/**
 * "Período" do painel de métricas (METRICAS-124, METRICAS-126): quatro links (7 dias, 30 dias,
 * 90 dias, Mês atual) com `aria-current` no escolhido, em vez do `<select>` que recalculava ao
 * mudar a opção — no teclado, a seta já trocaria de período a cada tecla (WCAG 3.2.2). A troca
 * é uma navegação no navegador (`?periodo=`): os links continuam montados na tela nova e o foco
 * fica no link ativado (WCAG 2.4.3). Enquanto a tela nova não chega, "Calculando…" numa região
 * viva, como o `wire:loading` do Laravel.
 */
export function PeriodNav({ periods }: { periods: readonly MetricsPeriodLink[] }) {
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const calculating = Object.values(pending).some(Boolean);
  return (
    <div className="min-w-0">
      <p id="periodo-rotulo" className="label">
        Período
      </p>
      <nav
        aria-labelledby="periodo-rotulo"
        className="flex flex-wrap gap-1"
        data-testid="metrics-periods"
      >
        {periods.map((period) => (
          <NextLink
            key={period.value}
            href={period.href}
            prefetch={false}
            scroll={false}
            aria-current={period.current ? 'page' : undefined}
            className={cn(
              'rounded-lg px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600',
              period.current
                ? 'bg-brand-600 text-white'
                : 'bg-white text-slate-700 ring-1 ring-slate-200 ring-inset hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800',
            )}
          >
            {period.label}
            <PendingReporter
              onChange={(value) =>
                setPending((current) =>
                  current[period.value] === value ? current : { ...current, [period.value]: value },
                )
              }
            />
          </NextLink>
        ))}
      </nav>
      <p
        role="status"
        className="mt-1 min-h-4 text-xs text-slate-500 dark:text-slate-400"
        data-testid="metrics-calculating"
      >
        {calculating ? METRICS_MESSAGES.calculating : ''}
      </p>
    </div>
  );
}
