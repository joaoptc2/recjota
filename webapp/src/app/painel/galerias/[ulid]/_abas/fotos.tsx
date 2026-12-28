import { AutoRefresh } from '@/components/galleries/admin/auto-refresh';
import { ItemsGrid } from '@/components/galleries/admin/items-grid';
import { LibraryAddDialog } from '@/components/galleries/admin/library-add-dialog';
import { MediaUploader } from '@/components/media/media-uploader';
import { Alert, Card, EmptyState } from '@/components/ui/display';
import type { GalleryAdmin } from '@/server/modules/galleries/queries';
import { GalleryStatus } from '@/shared/enums';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { GALLERY_LIMITS, GALLERY_MESSAGES } from '@/shared/rules/galleries';

const ACCEPTS_ITEMS: readonly GalleryStatus[] = [
  GalleryStatus.Draft,
  GalleryStatus.Open,
  GalleryStatus.Delivered,
];
const ALLOWS_REMOVAL: readonly GalleryStatus[] = [GalleryStatus.Draft, GalleryStatus.Open];

/**
 * Aba **Fotos** (F.2.1-B): **Enviar fotos** (o envio da biblioteca com `?galeria=`, que põe cada
 * arquivo na galeria assim que ele é guardado) e **Adicionar da biblioteca**; o andamento das
 * prévias com a marca d'água ("Prévias prontas: 120 de 300. Pode fechar a página: o servidor
 * continua.", relendo a página enquanto houver prévia por fazer) e as que falharam; os avisos de
 * 150 e de 1.000 fotos; e a grade em ordem natural do nome com **☆ Destacar** / **★ Destaque**
 * e **Tirar da galeria**.
 */
export function PhotosTab({ admin }: { admin: GalleryAdmin }) {
  const { gallery, client, proofs } = admin;
  const canAdd = admin.can.manage && ACCEPTS_ITEMS.includes(gallery.status);
  const atLimit = admin.items.length >= GALLERY_LIMITS.maxItems;
  const items = admin.items.map((item) => ({
    ulid: item.ulid,
    number: item.number,
    kind: item.kind,
    filename: item.filename,
    highlighted: item.highlighted,
    proofStatus: item.proofStatus,
    stale: !item.proofCurrent,
    selected: item.selected,
    released: item.released,
    fileDeleted: item.fileDeleted,
  }));

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <AutoRefresh active={proofs.pending > 0 && admin.retention.notice === null} />
      {proofs.total > 0 && proofs.pending > 0 && admin.retention.notice === null && (
        <Alert type="info" data-testid="proofs-progress">
          {GALLERY_MESSAGES.proofsProgress(proofs.ready, proofs.total)}
        </Alert>
      )}
      {proofs.failed > 0 && (
        <Alert type="error" live={false} data-testid="proofs-failed">
          {GALLERY_MESSAGES.proofsFailed(proofs.failed)}
        </Alert>
      )}
      {atLimit ? (
        <Alert type="info" live={false}>
          {GALLERY_MESSAGES.tooManyItems}
        </Alert>
      ) : (
        admin.items.length > GALLERY_LIMITS.warnItemsAt && (
          <Alert type="info" live={false}>
            {GALLERY_MESSAGES.manyItems}
          </Alert>
        )
      )}

      {admin.can.manage && gallery.status === GalleryStatus.Submitted && (
        <Alert type="info" live={false}>
          {GALLERY_MESSAGES.addLockedSubmitted}
        </Alert>
      )}
      {admin.can.manage && gallery.status === GalleryStatus.Closed && (
        <Alert type="info" live={false}>
          {GALLERY_MESSAGES.itemsLockedClosed}
        </Alert>
      )}

      {canAdd && !atLimit && (
        <Card className="flex min-w-0 flex-col gap-3 p-4">
          <div className="flex flex-wrap items-start gap-2">
            <MediaUploader
              clientUlid={client.ulid}
              folderUlid={admin.folderUlid}
              folderName={`Galerias › ${gallery.title}`}
              uploadUrl={GALLERY_ROUTES.upload({
                clientUlid: client.ulid,
                folderUlid: admin.folderUlid,
                galleryUlid: gallery.ulid,
              })}
              buttonLabel="Enviar fotos"
            />
            <LibraryAddDialog galleryUlid={gallery.ulid} clientUlid={client.ulid} />
          </div>
          <p className="text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
            As fotos ficam também na biblioteca do cliente, na pasta "Galerias › {gallery.title}".
            Fotos e vídeos de até 100 MB cada.
          </p>
        </Card>
      )}

      {items.length === 0 ? (
        <Card>
          <EmptyState title="Nenhuma foto ainda">
            {canAdd
              ? "Envie as fotos da sessão com 'Enviar fotos' ou traga da biblioteca com 'Adicionar da biblioteca'. As prévias com marca d'água ficam prontas em poucos minutos."
              : 'Quando alguém da equipe enviar as fotos, elas aparecem aqui.'}
          </EmptyState>
        </Card>
      ) : (
        <ItemsGrid
          galleryUlid={gallery.ulid}
          items={items}
          canManage={admin.can.manage}
          canRemove={ALLOWS_REMOVAL.includes(gallery.status)}
        />
      )}
    </div>
  );
}
