import type { Metadata } from 'next';
import { LinkButton } from '@/components/ui/button';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { QUOTE_SCREEN_MESSAGES as M } from '@/shared/rules/commercial/quote-screens';

export const metadata: Metadata = { title: M.portalNotFoundTitle };

/**
 * 404 do orçamento no portal, dentro da casca do portal: o endereço não existe, ou o orçamento
 * ficou sem versão para mostrar, ou é de um perfil que não está mais ativo (o rascunho e o de outro
 * cliente dão 403 pela policy). O texto diz o que fazer, sem tela técnica.
 */
export default function PortalQuoteNotFound() {
  return (
    <div role="alert" className="card p-5" data-testid="portal-quote-not-found">
      <p className="text-xs text-slate-600 dark:text-slate-400">Erro 404</p>
      <h1 className="mt-1 text-xl font-semibold tracking-tight">{M.portalNotFoundTitle}</h1>
      <p className="mt-1 text-slate-700 dark:text-slate-300">{M.portalNotFound}</p>
      <h2 className="mt-6 text-base font-semibold">O que fazer</h2>
      <p className="mt-2">{M.portalNotFoundTodo}</p>
      <LinkButton href={COMMERCIAL_ROUTES.portal()} className="mt-4">
        {M.portalListLink}
      </LinkButton>
    </div>
  );
}
