import type { Metadata } from 'next';
import { prorrogarPrazo } from '@/app/_actions/galleries';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { ExtendDeadlineDialog } from '@/components/galleries/admin/extend-deadline-dialog';
import { GalleryTabs } from '@/components/galleries/admin/gallery-tabs';
import { PublishControl } from '@/components/galleries/admin/publish-control';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { LinkButton } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { selectionExtrasViewByUlid } from '@/server/modules/galleries/extras';
import { loadGalleryPage, loadGalleryTab } from '@/server/modules/galleries/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { GalleryStatus } from '@/shared/enums';
import {
  GALLERY_ALERT_BADGE,
  GALLERY_NEUTRAL_BADGE,
  GALLERY_ROUTES,
  galleryEyebrow,
  parseGalleryTab,
} from '@/shared/galleries-view';
import { panelNoticeText } from '@/shared/panel-notices';
import { timezoneLabel } from '@/shared/rules/datetime';
import { ActivityTab } from './_abas/atividade';
import { SettingsTab } from './_abas/configuracoes';
import { DeliveryTab } from './_abas/entrega';
import { SelectionTab } from './_abas/escolha';
import { PhotosTab } from './_abas/fotos';
import { PeopleTab } from './_abas/pessoas';

type Params = Promise<{ ulid: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Título da aba: o da galeria, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(
    () => loadGalleryPage(ctx, ulid),
    (data) => data.admin.gallery.title,
  );
}

/**
 * `/painel/galerias/[ulid]?aba=` (ESPEC-FASES-2-4, F.2.1 e F.6.1): cabeçalho com a situação em
 * texto e cor, o prazo no fuso do cliente e o contador; **Publicar galeria** no rascunho; e as
 * abas Fotos, Pessoas, Escolha, Entrega, Atividade e Configurações (cada uma com endereço
 * próprio; só a aberta é lida). `galleries.view` na galeria (cliente alheio → 403, inexistente →
 * 404, pela policy das consultas). O que cada papel pode fazer vem de `admin.can`; o caso de uso
 * confere de novo.
 */
export default async function GalleryPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Query;
}) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const query = await searchParams;
  const data = await withPageErrors(() => loadGalleryPage(ctx, ulid));
  const tab = parseGalleryTab(first(query.aba));
  const tabData = await withPageErrors(() => loadGalleryTab(ctx, ulid, tab, query));
  const { admin, header } = data;
  const { gallery, client } = admin;
  const notice = panelNoticeText(query.aviso);

  return (
    <>
      <BackLink href={GALLERY_ROUTES.list({ cliente: client.ulid })}>{client.name}</BackLink>
      <PageFeedbackProvider initial={notice} consumeUrlNotice>
        <div className="flex min-w-0 flex-col gap-4" data-testid="gallery-header">
          <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <p className="eyebrow">{galleryEyebrow(gallery.status, gallery.round)}</p>
              <PageHeader titleOnMobile title={gallery.title} className="mt-1" />
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Badge classes={header.statusClasses}>{header.statusLabel}</Badge>
                {header.timeLabel !== null && (
                  <Badge classes={GALLERY_ALERT_BADGE}>{header.timeLabel}</Badge>
                )}
                {gallery.containsPatients && (
                  <Badge classes={GALLERY_NEUTRAL_BADGE}>Fotos de paciente</Badge>
                )}
                <span className="text-sm text-slate-600 dark:text-slate-300">
                  {header.itemsLabel}
                </span>
              </div>
              <ul className="mt-2 flex flex-col gap-0.5 text-sm text-slate-700 dark:text-slate-200">
                {header.deadlineLabel !== null && <li>{header.deadlineLabel}</li>}
                {header.counterLabel !== null && (
                  <li className="font-mono text-xs tracking-wide uppercase tabular-nums">
                    {header.counterLabel}
                  </li>
                )}
                {header.expiresLabel !== null && <li>{header.expiresLabel}</li>}
              </ul>
              {header.deadline !== null && (
                <div className="mt-3 flex flex-wrap gap-2" data-testid="gallery-deadline-actions">
                  {header.deadline.canExtend && (
                    <ExtendDeadlineDialog
                      action={prorrogarPrazo.bind(null, gallery.ulid)}
                      lockVersion={header.deadline.lockVersion}
                      defaultDueLocal={header.deadline.defaultDueLocal}
                      timeZoneLabel={timezoneLabel(header.deadline.timeZone)}
                    />
                  )}
                  <LinkButton href={header.deadline.registerHref} variant="secondary">
                    Registrar escolha pela agência
                  </LinkButton>
                </div>
              )}
            </div>
            {gallery.status === GalleryStatus.Draft && (
              <PublishControl galleryUlid={gallery.ulid} canShare={admin.can.share} />
            )}
          </div>
          {admin.retention.notice !== null && (
            <Alert type="info" live={false} data-testid="gallery-purged-notice">
              {admin.retention.notice}
            </Alert>
          )}
          <GalleryTabs
            galleryUlid={gallery.ulid}
            current={tab}
            counts={{ fotos: admin.items.length, pessoas: admin.reviewers.length }}
          />
          <section
            aria-label="Conteúdo da aba"
            className="min-w-0"
            data-testid={`gallery-tab-${tab}`}
          >
            {tabData.tab === 'fotos' && <PhotosTab admin={admin} />}
            {tabData.tab === 'pessoas' && <PeopleTab admin={admin} />}
            {tabData.tab === 'escolha' && (
              <SelectionTab
                admin={admin}
                selection={tabData.selection}
                extras={await selectionExtrasViewByUlid(ctx, gallery.ulid)}
              />
            )}
            {tabData.tab === 'entrega' && <DeliveryTab admin={admin} delivery={tabData.delivery} />}
            {tabData.tab === 'atividade' && (
              <ActivityTab admin={admin} activity={tabData.activity} />
            )}
            {tabData.tab === 'configuracoes' && (
              <SettingsTab
                admin={admin}
                watermarkLogo={data.watermarkLogo}
                packages={data.packages}
              />
            )}
          </section>
        </div>
      </PageFeedbackProvider>
    </>
  );
}
