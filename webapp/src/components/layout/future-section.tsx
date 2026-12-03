import type { ReactNode } from 'react';
import { cn } from '@/components/ui/cn';
import { EmptyState } from '@/components/ui/display';

/**
 * Bloco de uma tela já portada que depende de um módulo ainda por vir: diz
 * o que vai aparecer e em que fase, sem inventar dado, e manda usar o
 * sistema atual enquanto isso (como `ComingSoon`, mas dentro de um cartão).
 */
export function FutureSection({
  title,
  module,
  phase,
  children,
  className,
}: {
  title: string;
  module: string;
  phase: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('card', className)} aria-label={title}>
      <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 className="text-sm font-semibold">{title}</h2>
      </header>
      <EmptyState title={`${module} chega na ${phase} da nova versão`} className="py-6">
        <p>{children}</p>
        <p className="mt-2">Enquanto isso, faça isso no sistema atual: nada lá foi alterado.</p>
      </EmptyState>
    </section>
  );
}
