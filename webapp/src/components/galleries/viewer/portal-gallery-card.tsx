import NextLink from 'next/link';
import { Badge } from '@/components/ui/display';
import { GALLERY_ALERT_BADGE } from '@/shared/galleries-view';
import { GalleryCover } from './gallery-cover';

/** O que o cartão de uma galeria mostra no portal (lista "Fotos" e "Seu painel"). */
export interface PortalGalleryCardData {
  ulid: string;
  href: string;
  title: string;
  clientName: string | null;
  statusLabel: string;
  statusClasses: string;
  timeLabel: string | null;
  dueLabel: string | null;
  counterLabel: string | null;
  itemsLabel: string;
  coverUrl: string | null;
}

/**
 * Cartão de uma galeria no portal: a capa, o título (o cartão inteiro é o link), a situação em
 * texto e cor, "Prazo vencido", o perfil (com mais de um), as fotos, "12 de 25 incluídas" e
 * "Escolha até…". Texto do usuário quebra em qualquer ponto (sem rolagem lateral a 320 px).
 */
export function PortalGalleryCard({
  gallery,
  testId = 'portal-gallery-card',
}: {
  gallery: PortalGalleryCardData;
  testId?: string;
}) {
  return (
    <NextLink
      href={gallery.href}
      prefetch={false}
      data-testid={testId}
      data-gallery={gallery.ulid}
      className="card flex min-w-0 gap-3 overflow-hidden p-3 [overflow-wrap:anywhere] hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:hover:bg-slate-900"
    >
      <span className="relative block size-20 shrink-0 overflow-hidden rounded-lg bg-slate-100 sm:size-24 dark:bg-slate-800">
        <GalleryCover src={gallery.coverUrl} title={gallery.title} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-sm font-semibold">{gallery.title}</span>
        <span className="flex flex-wrap gap-1">
          <Badge classes={gallery.statusClasses}>{gallery.statusLabel}</Badge>
          {gallery.timeLabel !== null && (
            <Badge classes={GALLERY_ALERT_BADGE}>{gallery.timeLabel}</Badge>
          )}
        </span>
        {gallery.clientName !== null && (
          <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
            {gallery.clientName}
          </span>
        )}
        <span className="eyebrow">{gallery.itemsLabel}</span>
        {(gallery.counterLabel !== null || gallery.dueLabel !== null) && (
          <span className="text-sm text-slate-700 dark:text-slate-200">
            {[gallery.counterLabel, gallery.dueLabel].filter(Boolean).join(' · ')}
          </span>
        )}
      </span>
    </NextLink>
  );
}
