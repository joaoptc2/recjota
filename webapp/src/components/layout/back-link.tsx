import { ChevronLeft } from 'lucide-react';
import NextLink from 'next/link';
import type { ReactNode } from 'react';

/**
 * "← Clientes": caminho de volta nas telas de detalhe (no Laravel não
 * havia, TELAS-421; no PWA instalado não há o botão Voltar do navegador).
 */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <NextLink
      href={href}
      className="mb-3 inline-flex items-center gap-1 text-sm font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100"
    >
      <ChevronLeft aria-hidden="true" size={16} />
      {children}
    </NextLink>
  );
}
