import type { Metadata } from 'next';
import { forbidden, redirect } from 'next/navigation';
import { ClientSelector } from '@/components/clients/client-selector';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { PageHeader } from '@/components/layout/page-header';
import { CloudPicker } from '@/components/media/cloud-picker';
import { FolderBar } from '@/components/media/folder-bar';
import { LibraryFilters } from '@/components/media/library-filters';
import { MediaGrid, type MediaGridItem } from '@/components/media/media-grid';
import { MediaUploader } from '@/components/media/media-uploader';
import { Card, EmptyState } from '@/components/ui/display';
import { Pagination } from '@/components/ui/pagination';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { getLibraryCloudPicker } from '@/server/modules/cloud/queries';
import { loadMediaLibrary, type MediaLibraryPage } from '@/server/modules/media/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea, canOpenAgencyArea } from '@/server/modules/shell/navigation';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import { CLIENT_ROUTES, withPanelError } from '@/shared/panel-notices';
import { withPatientFilter } from '@/shared/rules/consents';
import { emptySearchMessage } from '@/shared/rules/media';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    async () => {
      assertCanOpenAgencyArea(ctx, 'media');
      return loadMediaLibrary(ctx, query);
    },
    () => 'Biblioteca',
  );
}

/** Estado vazio da grade: biblioteca vazia, pasta vazia ou busca sem resultado (MIDIA-193, MIDIA-341). */
function EmptyLibrary({ library }: { library: MediaLibraryPage }) {
  const { filters, client, folder } = library;
  const filtered = filters.search !== '' || filters.type !== 'todos' || filters.patient !== 'todas';
  if (filtered) {
    return (
      <EmptyState
        title="Nenhum arquivo encontrado"
        action={{
          label: 'Limpar a busca',
          href: MEDIA_ROUTES.library({ cliente: client.ulid, pasta: filters.folderUlid }),
          // O link some com o estado vazio: pelo teclado, o foco vai para o campo de busca
          // (ARQUITETURA §15, "Link que some com a navegação que ele faz").
          focusAfterNavigation: 'busca-midia',
        }}
      >
        {filters.patient !== 'todas' && filters.search === '' && filters.type === 'todos'
          ? 'Nenhuma mídia neste filtro de paciente. Escolha "Todas" em Paciente ou limpe a busca para ver tudo.'
          : emptySearchMessage({
              search: filters.search,
              type: filters.type,
              folderName: folder?.name ?? null,
            })}
      </EmptyState>
    );
  }
  if (folder !== null) {
    return (
      <EmptyState title="Nenhum arquivo nesta pasta">
        {library.permissions.canUpload
          ? 'Envie arquivos com esta pasta aberta, ou abra "Todas as mídias", selecione as mídias e use "Mover para".'
          : 'Quando a equipe guardar mídias nesta pasta, elas aparecem aqui.'}
      </EmptyState>
    );
  }
  return (
    <EmptyState title="Nenhum arquivo aqui ainda">
      Envie imagens e vídeos pelo botão "Enviar arquivos" ou escolha do Google Drive / OneDrive do
      cliente. O original fica fora da área pública; a interface usa apenas miniaturas.
    </EmptyState>
  );
}

/**
 * `/painel/biblioteca` (MIDIA-029, MIDIA-189 a MIDIA-195, TELAS-140 a
 * TELAS-142): `media.view`; o cliente pelo `?cliente=` (padrão: o primeiro
 * por nome; alheio → 403; sem nenhum cliente → volta para Clientes com o
 * erro). Filtros, pasta e página na URL. Envio por route handler em stream
 * (`MediaUploader`); mover, excluir e pastas por Server Action.
 */
export default async function MediaPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'media')) {
    forbidden();
  }
  const query = await searchParams;
  const result = await withPageErrors(() => loadMediaLibrary(ctx, query));
  if (result.kind === 'no-client') {
    redirect(withPanelError(CLIENT_ROUTES.list, 'sem-cliente-biblioteca'));
  }
  const library = result;
  const { client, filters, permissions } = library;
  // Seletor de nuvem só para quem envia mídia neste cliente (MIDIA-090).
  const cloud = permissions.canUpload
    ? await getLibraryCloudPicker(ctx, client.ulid, filters.folderUlid)
    : null;
  const folderLabels = new Map(library.folderOptions.map((folder) => [folder.ulid, folder.label]));
  const items: MediaGridItem[] = library.items.map((item) => ({
    ulid: item.ulid,
    filename: item.filename,
    isVideo: item.isVideo,
    isImage: item.isImage,
    sizeLabel: item.sizeLabel,
    dimensionsLabel: item.dimensionsLabel,
    durationLabel: item.durationLabel,
    processingStatus: item.processingStatus,
    thumbUrl: item.thumbUrl,
    previewUrl: item.previewUrl,
    originalUrl: item.originalUrl,
    downloadUrl: item.downloadUrl,
    createdAtLabel: item.createdAtLabel,
    folderLabel: item.folderUlid === null ? null : (folderLabels.get(item.folderUlid) ?? null),
    patient: item.patient,
  }));
  const currentQuery = {
    cliente: client.ulid,
    pasta: filters.folderUlid,
    busca: filters.search,
    tipo: filters.type,
  };
  const pageParams: Record<string, string> = Object.fromEntries(
    new URL(withPatientFilter(MEDIA_ROUTES.library(currentQuery), filters.patient), 'http://local')
      .searchParams,
  );

  return (
    <>
      <PageHeader
        title="Biblioteca"
        subtitle={client.name}
        actions={
          // Trocar de cliente mantém a busca e o tipo (TELAS-384); a pasta é do cliente e sai.
          <ClientSelector
            options={library.clientOptions}
            selectedUlid={client.ulid}
            keep={Object.fromEntries(
              Object.entries({
                busca: filters.search,
                tipo: filters.type,
                paciente: filters.patient,
              }).filter(
                ([key, value]) =>
                  value !== '' &&
                  !(key === 'tipo' && value === 'todos') &&
                  !(key === 'paciente' && value === 'todas'),
              ),
            )}
          />
        }
      />
      <div className="mt-4 lg:mt-6">
        <PageFeedbackProvider key={client.ulid}>
          <Card className="space-y-4 p-4">
            {/*
              Sem busca e tipo na key: remontar tiraria o foco do campo no meio da digitação.
              As keys dos irmãos têm prefixo próprio: key repetida entre irmãos faz o React
              guardar cópias velhas do componente na tela.
            */}
            <LibraryFilters
              key={`filtros:${client.ulid}:${filters.folderUlid ?? ''}`}
              clientUlid={client.ulid}
              folderUlid={filters.folderUlid}
              search={filters.search}
              type={filters.type}
              patient={filters.patient}
            />
            {permissions.canUpload && (
              <MediaUploader
                key={`envio:${client.ulid}:${filters.folderUlid ?? ''}`}
                clientUlid={client.ulid}
                folderUlid={filters.folderUlid}
                folderName={library.folder?.name ?? null}
                firstPageHref={MEDIA_ROUTES.library(currentQuery)}
                onFirstPage={library.page === 1}
              />
            )}
            {cloud !== null && (
              <CloudPicker key={`nuvem:${client.ulid}:${filters.folderUlid ?? ''}`} data={cloud} />
            )}
            <FolderBar
              clientUlid={client.ulid}
              filters={{ busca: filters.search, tipo: filters.type }}
              breadcrumb={library.breadcrumb}
              folders={library.folders}
              current={library.folder}
              canManage={permissions.canManageFolders}
            />
          </Card>

          <section className="mt-4" aria-label="Arquivos">
            {items.length === 0 ? (
              <Card>
                <EmptyLibrary library={library} />
              </Card>
            ) : (
              <>
                <MediaGrid
                  clientUlid={client.ulid}
                  items={items}
                  folderOptions={library.folderOptions}
                  currentFolderUlid={filters.folderUlid}
                  canDelete={permissions.canDelete}
                  canMove={permissions.canMove}
                  patientPermissions={library.patient.permissions}
                />
                <Pagination
                  className="mt-4"
                  page={library.page}
                  totalPages={library.totalPages}
                  basePath="/painel/biblioteca"
                  searchParams={pageParams}
                  perPage={library.perPage}
                  totalItems={library.totalItems}
                />
              </>
            )}
          </section>
        </PageFeedbackProvider>
      </div>
    </>
  );
}
