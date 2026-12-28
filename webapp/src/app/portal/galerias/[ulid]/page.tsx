import type { Metadata } from 'next';
import { cache } from 'react';
import {
  baixarTodasNoPortal,
  enviarEscolhaNoPortal,
  marcarFotoNoPortal,
  pedirAjusteNoPortal,
  sugerirFotoNoPortal,
} from '@/app/_actions/galleries';
import { GalleryViewer } from '@/components/galleries/viewer/gallery-viewer';
import { BackLink } from '@/components/layout/back-link';
import { LinkButton } from '@/components/ui/button';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { getPortalGallery, type ViewerQuery } from '@/server/modules/galleries/viewer';
import { requireClientContext } from '@/server/modules/shell/guards';
import { GALLERY_ROUTES } from '@/shared/galleries-view';

type Props = {
  params: Promise<{ ulid: string }>;
  searchParams: Promise<ViewerQuery>;
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Uma leitura por requisição: o título da aba e a página leem o mesmo resultado (a primeira
 * visita cria a linha de quem escolhe pelo portal, F.2.4; não precisa rodar duas vezes).
 */
const load = cache(async (ulid: string, filtro?: string, pagina?: string) => {
  const ctx = await requireClientContext();
  return getPortalGallery(ctx, ulid, { filtro, pagina });
});

/**
 * Título da aba ("{galeria} — {cliente}", do layout do portal); inexistente, rascunho ou cliente
 * arquivado → o do `not-found.tsx`; de outro cliente ou com paciente para quem só acompanha → o
 * da página de acesso negado (B-26).
 */
export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { ulid } = await params;
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => load(ulid, first(query.filtro), first(query.pagina)),
    (view) => (view.kind === 'viewer' ? view.data.title : view.galleryTitle),
  );
}

/**
 * `/portal/galerias/<ulid>` (ESPEC-FASES-2-4 F.2.4): a mesma grade do link, dentro da casca do
 * portal, sem PIN nem cookie (a sessão é a do portal). Quem decide é o papel: aprovador do cliente
 * marca e envia; quem só acompanha sugere e pede ajuste. Encerrada ou vencida → o aviso com a data
 * e o caminho de volta. As ações ficam ligadas ao ULID da galeria por `.bind`.
 */
export default async function PortalGalleryPage({ params, searchParams }: Props) {
  const { ulid } = await params;
  const query = await searchParams;
  const view = await withPageErrors(() => load(ulid, first(query.filtro), first(query.pagina)));

  if (view.kind === 'unavailable') {
    return (
      <>
        <BackLink href={GALLERY_ROUTES.portalList}>Fotos</BackLink>
        <section role="alert" className="card p-5" data-testid="portal-gallery-unavailable">
          <p className="eyebrow [overflow-wrap:anywhere]">{view.galleryTitle}</p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">{view.title}</h1>
          <p className="mt-2 text-slate-700 dark:text-slate-200">{view.message}</p>
          <LinkButton href={GALLERY_ROUTES.portalList} className="mt-4">
            Ver suas galerias
          </LinkButton>
        </section>
      </>
    );
  }

  const galleryUlid = view.data.galleryUlid;
  return (
    <>
      <BackLink href={GALLERY_ROUTES.portalList}>Fotos</BackLink>
      <GalleryViewer
        data={view.data}
        actions={{
          select: marcarFotoNoPortal.bind(null, galleryUlid),
          suggest: sugerirFotoNoPortal.bind(null, galleryUlid),
          comment: pedirAjusteNoPortal.bind(null, galleryUlid),
          submit: enviarEscolhaNoPortal.bind(null, galleryUlid),
          zip: baixarTodasNoPortal.bind(null, galleryUlid),
        }}
      />
    </>
  );
}
