import type { Metadata } from 'next';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { LinkButton } from '@/components/ui/button';
import { PORTAL_ROUTES } from '@/shared/approval-queue-view';

export const metadata: Metadata = { title: ERROR_CONTENT[404].title };

/**
 * 404 de um endereço inexistente do portal, dentro da casca do portal (o menu, a logo e o nome do
 * cliente na aba, "Página não encontrada — {cliente}"), com os textos do 404 e o caminho de volta
 * para "Seu painel". Nada técnico.
 */
export default function PortalNotFound() {
  const content = ERROR_CONTENT[404];
  return (
    <div role="alert" className="card p-5" data-testid="portal-not-found">
      <p className="text-xs text-slate-500 dark:text-slate-400">Erro 404</p>
      <h1 className="mt-1 text-xl font-semibold tracking-tight">{content.title}</h1>
      <p className="mt-1 text-slate-600 dark:text-slate-300">{content.happened}</p>
      <h2 className="mt-6 text-base font-semibold">O que fazer</h2>
      <p className="mt-2">{content.whatToDo}</p>
      <LinkButton href={PORTAL_ROUTES.home} className="mt-4">
        Ir para o seu painel
      </LinkButton>
    </div>
  );
}
