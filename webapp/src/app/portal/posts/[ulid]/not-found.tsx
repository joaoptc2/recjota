import type { Metadata } from 'next';
import { LinkButton } from '@/components/ui/button';
import { PORTAL_ROUTES } from '@/shared/approval-queue-view';

export const metadata: Metadata = { title: 'Post não disponível' };

/**
 * 404 da página do post no portal, dentro da casca do portal: o post não
 * existe, foi removido, é de um perfil arquivado ou ainda está em preparação
 * pela equipe (rascunho e revisão interna não aparecem para o cliente,
 * ARQUITETURA seção 22). O texto diz o que fazer, sem tela técnica.
 */
export default function PortalPostNotFound() {
  return (
    <div role="alert" className="card p-5" data-testid="portal-post-not-found">
      <p className="text-xs text-slate-500 dark:text-slate-400">Erro 404</p>
      <h1 className="mt-1 text-xl font-semibold tracking-tight">Post não disponível</h1>
      <p className="mt-1 text-slate-600 dark:text-slate-300">
        Este post não existe, foi removido, ainda está em preparação pela equipe ou é de um perfil
        que não está mais ativo no sistema.
      </p>
      <h2 className="mt-6 text-base font-semibold">O que fazer</h2>
      <p className="mt-2">
        Veja no seu painel os posts que aguardam você. Se recebeu este endereço da agência, peça um
        novo: o post aparece aqui quando for enviado para a sua aprovação. Se o perfil deixou de
        aparecer e você acha que é um engano, fale com a agência.
      </p>
      <LinkButton href={PORTAL_ROUTES.home} className="mt-4">
        Ir para o seu painel
      </LinkButton>
    </div>
  );
}
