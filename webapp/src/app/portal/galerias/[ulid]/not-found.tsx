import type { Metadata } from 'next';
import { LinkButton } from '@/components/ui/button';
import { GALLERY_ROUTES } from '@/shared/galleries-view';

export const metadata: Metadata = { title: 'Galeria não disponível' };

/**
 * 404 da galeria no portal, dentro da casca do portal: a galeria não existe, foi excluída, ainda
 * está em preparação ou é de um perfil que não está mais ativo. O texto diz o que fazer, sem tela
 * técnica.
 */
export default function PortalGalleryNotFound() {
  return (
    <div role="alert" className="card p-5" data-testid="portal-gallery-not-found">
      <p className="text-xs text-slate-500 dark:text-slate-400">Erro 404</p>
      <h1 className="mt-1 text-xl font-semibold tracking-tight">Galeria não disponível</h1>
      <p className="mt-1 text-slate-600 dark:text-slate-300">
        Esta galeria não existe, foi removida, ainda está em preparação pela equipe ou é de um
        perfil que não está mais ativo no sistema.
      </p>
      <h2 className="mt-6 text-base font-semibold">O que fazer</h2>
      <p className="mt-2">
        Veja em Fotos as galerias publicadas para você. Se recebeu este endereço da agência e acha
        que é um engano, fale com a agência.
      </p>
      <LinkButton href={GALLERY_ROUTES.portalList} className="mt-4">
        Ver suas galerias
      </LinkButton>
    </div>
  );
}
