import type { Metadata } from 'next';
import Link from 'next/link';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { GalleryCard } from '@/components/galleries/admin/gallery-card';
import { PageHeader } from '@/components/layout/page-header';
import { buttonClasses, LinkButton } from '@/components/ui/button';
import { Card, EmptyState } from '@/components/ui/display';
import { Select } from '@/components/ui/form';
import { Pagination } from '@/components/ui/pagination';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadGalleriesPage } from '@/server/modules/galleries/pages';
import { GALLERY_LIST_PAGE_SIZE } from '@/server/modules/galleries/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import {
  GALLERY_MESSAGES,
  GALLERY_ROUTES,
  GALLERY_STATUS_FILTERS,
  galleryStatusFilterLabel,
} from '@/shared/galleries-view';
import { CLIENT_ROUTES, panelNoticeText } from '@/shared/panel-notices';

type Query = Promise<Record<string, string | string[] | undefined>>;

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Query;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadGalleriesPage(ctx, query),
    () => 'Galerias',
  );
}

/**
 * `/painel/galerias` (ESPEC-FASES-2-4, F.6.1): as galerias dos clientes que a pessoa alcança,
 * as mais novas primeiro, 20 por página, com filtros Cliente e Situação (inclui o calculado
 * "Prazo vencido"). `galleries.view` (toda a agência); "Nova galeria" com `galleries.manage`.
 * Os filtros são um formulário GET (funciona sem JavaScript; o "Filtrar" envia, nunca a troca da
 * opção, WCAG 3.2.2). Estado vazio com o próximo passo.
 */
export default async function GalleriesPage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const params = await searchParams;
  const page = await withPageErrors(() => loadGalleriesPage(ctx, params));
  const notice = panelNoticeText(params.aviso);
  const keep: Record<string, string> = {};
  if (page.client !== null) keep.cliente = page.client.ulid;
  if (page.status !== null) keep.status = page.status;

  return (
    <>
      <PageHeader
        title="Galerias"
        subtitle={page.client?.name ?? 'Provas com marca d’água, escolha e entrega'}
        actions={
          page.createHref !== null ? (
            <LinkButton href={page.createHref} prefetch={false}>
              Nova galeria
            </LinkButton>
          ) : undefined
        }
      />
      <div className="mt-4 lg:mt-6">
        <PageFeedbackProvider initial={notice} consumeUrlNotice>
          {page.clientOptions.length === 0 ? (
            <Card data-testid="galleries-no-client">
              {page.seesEveryClient ? (
                <EmptyState
                  title="Nenhum cliente cadastrado"
                  action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
                >
                  A galeria é de um cliente. Cadastre o primeiro cliente em Clientes e volte aqui
                  para criar a galeria dele.
                </EmptyState>
              ) : (
                <EmptyState title="Nenhum cliente atribuído a você">
                  Peça a um administrador para vincular você a um cliente. As galerias dos clientes
                  que você acompanha aparecem aqui.
                </EmptyState>
              )}
            </Card>
          ) : (
            <>
              <form
                method="get"
                className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
                aria-label="Filtrar galerias"
              >
                {page.clientOptions.length > 1 && (
                  <div className="min-w-0 sm:w-64">
                    <label htmlFor="filtro-cliente" className="label">
                      Cliente
                    </label>
                    <Select
                      id="filtro-cliente"
                      name="cliente"
                      defaultValue={page.client?.ulid ?? ''}
                      className="w-full"
                    >
                      <option value="">Todos os clientes</option>
                      {page.clientOptions.map((option) => (
                        <option key={option.ulid} value={option.ulid}>
                          {option.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}
                <div className="min-w-0 sm:w-56">
                  <label htmlFor="filtro-situacao" className="label">
                    Situação
                  </label>
                  <Select
                    id="filtro-situacao"
                    name="status"
                    defaultValue={page.status ?? ''}
                    className="w-full"
                  >
                    <option value="">Todas</option>
                    {GALLERY_STATUS_FILTERS.map((filter) => (
                      <option key={filter} value={filter}>
                        {galleryStatusFilterLabel(filter)}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="flex gap-2">
                  <button type="submit" className={buttonClasses('secondary')}>
                    Filtrar
                  </button>
                  {page.filtered && (
                    <Link href={GALLERY_ROUTES.list()} className={buttonClasses('ghost')}>
                      Limpar filtros
                    </Link>
                  )}
                </div>
              </form>

              {page.rows.length === 0 ? (
                <Card data-testid="galleries-empty">
                  {/* Só o cliente escolhido não é "filtro" para o vazio: o próximo passo é criar. */}
                  {page.status !== null ? (
                    <EmptyState
                      title="Nenhuma galeria com esses filtros"
                      action={{ label: 'Limpar filtros', href: GALLERY_ROUTES.list() }}
                    >
                      Troque o cliente ou a situação, ou limpe os filtros para ver todas.
                    </EmptyState>
                  ) : (
                    <EmptyState
                      title={
                        page.client === null
                          ? 'Nenhuma galeria ainda'
                          : `Nenhuma galeria de ${page.client.name} ainda`
                      }
                      action={
                        page.createHref === null
                          ? undefined
                          : { label: 'Nova galeria', href: page.createHref }
                      }
                    >
                      {page.createHref === null
                        ? 'Quando alguém da agência criar uma galeria, ela aparece aqui.'
                        : GALLERY_MESSAGES.agencyEmpty}
                    </EmptyState>
                  )}
                </Card>
              ) : (
                <>
                  <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2" data-testid="gallery-list">
                    {page.rows.map((row) => (
                      <li key={row.ulid} className="min-w-0">
                        <GalleryCard gallery={row} showClient={page.client === null} />
                      </li>
                    ))}
                  </ul>
                  <Pagination
                    page={page.page}
                    totalPages={page.totalPages}
                    basePath={GALLERY_ROUTES.list()}
                    searchParams={keep}
                    perPage={GALLERY_LIST_PAGE_SIZE}
                    totalItems={page.total}
                    className="mt-4"
                  />
                </>
              )}
            </>
          )}
        </PageFeedbackProvider>
      </div>
    </>
  );
}
