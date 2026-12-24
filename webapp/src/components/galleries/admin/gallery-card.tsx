import NextLink from 'next/link';
import { Badge } from '@/components/ui/display';
import { GALLERY_ALERT_BADGE, GALLERY_NEUTRAL_BADGE } from '@/shared/galleries-view';

/** O que o cartão de uma galeria mostra (lista e página do cliente). */
export interface GalleryCardData {
  ulid: string;
  href: string;
  title: string;
  clientName: string;
  statusLabel: string;
  statusClasses: string;
  timeLabel: string | null;
  itemsLabel: string;
  selectionLabel: string | null;
  deadlineLabel: string | null;
  activityLabel: string | null;
  containsPatients: boolean;
  modeLabel: string;
}

/**
 * Cartão de uma galeria: título (link para a página dela), cliente, situação em texto e cor,
 * os estados calculados ("Prazo vencido", "Expirada"), "Paciente", fotos, escolha, prazo e a
 * última atividade. Texto do usuário quebra em qualquer ponto (sem rolagem lateral a 320 px).
 */
export function GalleryCard({
  gallery,
  showClient = true,
}: {
  gallery: GalleryCardData;
  showClient?: boolean;
}) {
  return (
    <article
      className="card flex min-w-0 flex-col gap-2 p-4 [overflow-wrap:anywhere]"
      data-gallery={gallery.ulid}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="min-w-0 text-sm font-semibold">
          <NextLink
            href={gallery.href}
            prefetch={false}
            className="hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
          >
            {gallery.title}
          </NextLink>
        </h2>
        <span className="flex shrink-0 flex-wrap gap-1">
          <Badge classes={gallery.statusClasses}>{gallery.statusLabel}</Badge>
          {gallery.timeLabel !== null && (
            <Badge classes={GALLERY_ALERT_BADGE}>{gallery.timeLabel}</Badge>
          )}
          {gallery.containsPatients && <Badge classes={GALLERY_NEUTRAL_BADGE}>Paciente</Badge>}
        </span>
      </div>
      {showClient && (
        <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
          {gallery.clientName}
        </p>
      )}
      <p className="eyebrow">
        {gallery.modeLabel} · {gallery.itemsLabel}
      </p>
      {(gallery.selectionLabel !== null || gallery.deadlineLabel !== null) && (
        <p className="text-sm text-slate-700 dark:text-slate-200">
          {[gallery.selectionLabel, gallery.deadlineLabel].filter(Boolean).join(' · ')}
        </p>
      )}
      {gallery.activityLabel !== null && (
        <p className="text-xs text-slate-600 dark:text-slate-400">{gallery.activityLabel}</p>
      )}
    </article>
  );
}
