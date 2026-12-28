import type { ReactNode } from 'react';
import { cn } from '@/components/ui/cn';
import { EmptyState } from '@/components/ui/display';
import { type Arrival, arrivalTitle } from './coming-soon';

/**
 * Bloco de uma tela já portada que depende de um módulo ainda por vir: diz
 * o que vai aparecer e em que fase, sem inventar dado, e manda usar o
 * sistema atual enquanto isso (como `ComingSoon`, mas dentro de um cartão).
 * O verbo concorda com o módulo (`verb`, B-29).
 */
export function FutureSection({
  title,
  module,
  verb,
  phase,
  children,
  className,
}: Arrival & {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('card', className)} aria-label={title}>
      <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 className="text-sm font-semibold">{title}</h2>
      </header>
      <EmptyState title={arrivalTitle({ module, verb, phase })} className="py-6">
        <p>{children}</p>
        <p className="mt-2">Enquanto isso, faça isso no sistema atual: nada lá foi alterado.</p>
      </EmptyState>
    </section>
  );
}
