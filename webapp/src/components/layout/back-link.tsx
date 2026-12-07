import { ChevronLeft } from 'lucide-react';
import NextLink from 'next/link';
import type { ReactNode } from 'react';

/**
 * "← Clientes": caminho de volta nas telas de detalhe (no Laravel não
 * havia, TELAS-421; no PWA instalado não há o botão Voltar do navegador).
 * O texto pode ser dado do usuário (o nome do cliente, até 255 caracteres sem
 * espaço, no "← <cliente>" da edição): fica num elemento próprio que encolhe
 * e quebra em qualquer ponto, em vez de virar item anônimo do flex com
 * min-width:auto e alargar a página.
 */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <NextLink
      href={href}
      className="mb-3 inline-flex max-w-full items-start gap-1 text-sm font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100"
    >
      <ChevronLeft aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </NextLink>
  );
}
