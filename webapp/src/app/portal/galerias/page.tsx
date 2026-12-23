import type { Metadata } from 'next';
import { PortalGalleryCard } from '@/components/galleries/viewer/portal-gallery-card';
import { PageHeader } from '@/components/layout/page-header';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { listPortalGalleries } from '@/server/modules/galleries/viewer';
import { requireClientContext } from '@/server/modules/shell/guards';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';

const TITLE = 'Fotos';

/** Título da aba: "Fotos — {cliente}" (modelo do layout), ou o do 403 sem `galleries.view` (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireClientContext();
  return titleOrHttpInterrupt(
    () => listPortalGalleries(ctx),
    () => TITLE,
  );
}

/**
 * `/portal/galerias` — "Fotos" (ESPEC-FASES-2-4 F.2.4): as galerias publicadas do cliente, da mais
 * recente para a mais antiga, com a capa, a situação, "12 de 25 incluídas" e o prazo. Galeria com
 * paciente não aparece para quem só acompanha. Sem galeria, o estado vazio diz o que acontece
 * depois. Nada técnico (token, fila) aparece aqui.
 */
export default async function PortalGalleriesPage() {
  const ctx = await requireClientContext();
  const { cards, agencyName } = await withPageErrors(() => listPortalGalleries(ctx));

  return (
    <>
      <PageHeader variant="portal" title={TITLE} subtitle="Suas galerias de fotos e vídeos" />
      {cards.length === 0 ? (
        <Card className="mt-5" data-testid="portal-galleries-empty">
          <EmptyState title="Nenhuma galeria ainda">
            {GALLERY_MESSAGES.portalEmpty(agencyName)}
          </EmptyState>
        </Card>
      ) : (
        <ul className="mt-5 grid gap-3 sm:grid-cols-2" data-testid="portal-galleries">
          {cards.map((card) => (
            <li key={card.ulid} className="min-w-0">
              <PortalGalleryCard gallery={card} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
