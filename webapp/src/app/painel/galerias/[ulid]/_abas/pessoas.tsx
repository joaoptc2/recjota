import Link from 'next/link';
import {
  desativarLink,
  desbloquearLink,
  removerPessoaDaGaleria,
  salvarPessoaDaGaleria,
} from '@/app/_actions/galleries';
import { ActionButton } from '@/components/feedback/page-feedback';
import { ReviewerForm } from '@/components/galleries/admin/reviewer-form';
import { ReviewerLinkActions } from '@/components/galleries/admin/reviewer-link-actions';
import { Alert, Badge, Card, EmptyState } from '@/components/ui/display';
import type { GalleryAdmin, GalleryAdminReviewer } from '@/server/modules/galleries/queries';
import { GalleryReviewerRole, GalleryStatus } from '@/shared/enums';
import {
  GALLERY_ALERT_BADGE,
  GALLERY_NEUTRAL_BADGE,
  GALLERY_ROUTES,
  galleryLinkLabel,
  galleryOpenedLabel,
} from '@/shared/galleries-view';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';

/**
 * Aba **Pessoas** (F.2.1-D/E): os aprovadores do portal aparecem sozinhos ("Dra. Ana · Decide
 * (portal)"); quem entra por link tem a situação do link (nunca o link em si), quando abriu e as
 * ações **Copiar link**, **Enviar pelo WhatsApp**, **Gerar link novo**, **Desativar link**,
 * **Desbloquear** e **Remover**. **Adicionar pessoa** no fim. O PIN fica em Configurações ›
 * Acesso (a recusa do "Publicar galeria" aponta para lá); aqui só a situação, com o atalho.
 * Quem não compartilha (criador) vê a lista sem as ações, com o motivo.
 */
export function PeopleTab({ admin }: { admin: GalleryAdmin }) {
  const { gallery, client } = admin;
  const live = gallery.status !== GalleryStatus.Draft && gallery.status !== GalleryStatus.Closed;
  const hasDecider = admin.reviewers.some(
    (reviewer) => reviewer.role === GalleryReviewerRole.Decider,
  );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {!admin.can.share && (
        <Alert type="info" live={false}>
          {GALLERY_MESSAGES.creatorCannotShare}
        </Alert>
      )}
      {gallery.status === GalleryStatus.Draft && !hasDecider && (
        <Alert type="info" live={false}>
          {GALLERY_MESSAGES.publishNeedsDecider}
        </Alert>
      )}
      <Card className="p-0">
        {admin.reviewers.length === 0 ? (
          <EmptyState title="Ninguém nesta galeria ainda">
            Adicione quem vai escolher as fotos em "Adicionar pessoa", logo abaixo. Os aprovadores
            do cliente com acesso ao portal entram sozinhos.
          </EmptyState>
        ) : (
          <ul
            className="divide-y divide-slate-200 dark:divide-slate-800"
            data-testid="gallery-people"
          >
            {admin.reviewers.map((reviewer) => (
              <ReviewerRow
                key={reviewer.ulid}
                reviewer={reviewer}
                timeZone={client.timeZone}
                canShare={admin.can.share}
                live={live}
              />
            ))}
          </ul>
        )}
      </Card>

      <Card className="flex min-w-0 flex-col gap-1 p-4">
        <h2 className="text-base font-semibold">PIN da galeria</h2>
        <p className="text-sm text-slate-700 dark:text-slate-200">
          {gallery.hasPin
            ? 'Ligado: quem abre o link digita os 6 números antes de ver as fotos.'
            : 'Desligado: quem tem o link entra direto.'}{' '}
          <Link
            href={`${GALLERY_ROUTES.show(gallery.ulid, 'configuracoes')}#acesso`}
            className="font-medium text-brand-700 underline underline-offset-2 dark:text-brand-300"
          >
            Mudar em Configurações › Acesso
          </Link>
        </p>
      </Card>

      {admin.can.share && gallery.status !== GalleryStatus.Closed && (
        <Card className="flex min-w-0 flex-col gap-3 p-4">
          <h2 className="text-base font-semibold">Adicionar pessoa</h2>
          <ReviewerForm action={salvarPessoaDaGaleria.bind(null, gallery.ulid)} />
        </Card>
      )}
    </div>
  );
}

function ReviewerRow({
  reviewer,
  timeZone,
  canShare,
  live,
}: {
  reviewer: GalleryAdminReviewer;
  timeZone: string;
  canShare: boolean;
  live: boolean;
}) {
  const portal = reviewer.linkState === 'portal';
  const roleLabel = `${GalleryReviewerRole.label(reviewer.role)}${portal ? ' (portal)' : ''}`;
  return (
    <li className="flex min-w-0 flex-col gap-2 p-4" data-testid="gallery-person">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <p className="font-medium [overflow-wrap:anywhere]">{reviewer.name}</p>
        <span className="text-sm text-slate-600 dark:text-slate-300">· {roleLabel}</span>
        {reviewer.linkState === 'locked' && (
          <Badge classes={GALLERY_ALERT_BADGE}>Link bloqueado</Badge>
        )}
        {reviewer.linkState === 'revoked' && (
          <Badge classes={GALLERY_NEUTRAL_BADGE}>Link desativado</Badge>
        )}
      </div>
      {(reviewer.email !== null || reviewer.phone !== null) && (
        <p className="text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
          {[reviewer.email, reviewer.phone].filter(Boolean).join(' · ')}
        </p>
      )}
      <p className="text-sm text-slate-700 dark:text-slate-200">
        {galleryLinkLabel(reviewer.linkState, reviewer.linkIssuedAt, timeZone)} ·{' '}
        {galleryOpenedLabel(reviewer.lastOpenedAt, timeZone)}
      </p>
      {canShare && !portal && (
        <div className="flex min-w-0 flex-col gap-2">
          <ReviewerLinkActions
            reviewerUlid={reviewer.ulid}
            name={reviewer.name}
            hasEmail={reviewer.email !== null}
            hasLink={reviewer.linkState === 'active'}
            canIssue={live}
          />
          <div className="flex flex-wrap gap-2">
            {reviewer.linkState === 'locked' && (
              <ActionButton action={desbloquearLink.bind(null, reviewer.ulid)}>
                Desbloquear
              </ActionButton>
            )}
            {reviewer.linkState === 'active' && (
              <ActionButton
                action={desativarLink.bind(null, reviewer.ulid)}
                confirm={`Desativar o link de ${reviewer.name}? Quem tiver este link não entra mais na galeria.`}
                confirmLabel="Desativar link"
              >
                Desativar link
              </ActionButton>
            )}
            <ActionButton
              action={removerPessoaDaGaleria.bind(null, reviewer.ulid)}
              confirm={`Remover ${reviewer.name} da galeria? O link dela deixa de valer; as escolhas e os pedidos continuam com o nome.`}
              confirmLabel="Remover"
            >
              Remover
            </ActionButton>
          </div>
        </div>
      )}
    </li>
  );
}
