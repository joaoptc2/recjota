import { liberarDownload, prepararZip, salvarLinkFinal } from '@/app/_actions/galleries';
import { ActionButton } from '@/components/feedback/page-feedback';
import { ActionFormDialog } from '@/components/galleries/admin/action-form-dialog';
import { AutoRefresh } from '@/components/galleries/admin/auto-refresh';
import { FinalFilePicker } from '@/components/galleries/admin/final-file-picker';
import { ReleaseDialog } from '@/components/galleries/admin/release-dialog';
import { MediaUploader } from '@/components/media/media-uploader';
import { buttonClasses } from '@/components/ui/button';
import { Alert, Badge, Card, EmptyState } from '@/components/ui/display';
import type {
  GalleryAdmin,
  GalleryDeliveryItem,
  GalleryDeliveryScreen,
} from '@/server/modules/galleries/queries';
import { GalleryDownloadStatus, GalleryMode, GalleryStatus } from '@/shared/enums';
import { GALLERY_NEUTRAL_BADGE, GALLERY_ROUTES } from '@/shared/galleries-view';
import { formatIn } from '@/shared/rules/datetime';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { GALLERY_ACTION_FIELDS as A } from '@/shared/schemas/galleries';

function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024))).toLocaleString('pt-BR')} MB`;
}

/**
 * Aba **Entrega** (F.2.1-H): **Enviar fotos editadas** (o envio com `papel=final`, que pareia
 * cada editada pelo nome da foto), a situação de cada foto (editada, link do vídeo final, sem
 * editada) com **Trocar arquivo** / **Link do arquivo final**, **Liberar download** (escolhidas,
 * todas ou as marcadas, com a regra das extras) e o .zip das liberadas para a agência baixar.
 */
export function DeliveryTab({
  admin,
  delivery,
}: {
  admin: GalleryAdmin;
  delivery: GalleryDeliveryScreen;
}) {
  const { gallery, client } = admin;
  const hasSelection = gallery.mode === GalleryMode.Selection;
  const live = GalleryStatus.isLive(gallery.status);
  const canUploadFinals = admin.can.manage && gallery.status !== GalleryStatus.Closed;
  const withFinal = delivery.items.filter(
    (item) => item.finalFilename !== null || item.hasExternalFinal,
  ).length;
  const chosen = hasSelection ? delivery.items.filter((item) => item.selected) : delivery.items;
  const others = hasSelection ? delivery.items.filter((item) => !item.selected) : [];
  const zip = delivery.zip;
  const zipPending = zip !== null && zip.status === GalleryDownloadStatus.Pending;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <AutoRefresh active={zipPending} />
      <Card className="flex min-w-0 flex-col gap-3 p-4">
        <p className="eyebrow">
          {delivery.releasedCount} DE {delivery.items.length} LIBERADAS · {withFinal}{' '}
          {withFinal === 1 ? 'EDITADA' : 'EDITADAS'}
        </p>
        <div className="flex flex-wrap items-start gap-2">
          {canUploadFinals && delivery.items.length > 0 && (
            <MediaUploader
              clientUlid={client.ulid}
              folderUlid={admin.folderUlid}
              folderName={`Galerias › ${gallery.title}`}
              uploadUrl={GALLERY_ROUTES.upload({
                clientUlid: client.ulid,
                folderUlid: admin.folderUlid,
                galleryUlid: gallery.ulid,
                final: true,
              })}
              buttonLabel="Enviar fotos editadas"
            />
          )}
          {admin.can.deliver && live && (
            <ReleaseDialog
              action={liberarDownload.bind(null, gallery.ulid)}
              facts={{
                hasSelection,
                selectedCount: delivery.selectedCount,
                totalCount: delivery.items.length,
                releasedCount: delivery.releasedCount,
                selectedUnreleased: delivery.selectedUnreleased,
                allUnreleased: delivery.allUnreleased,
                includedCount: delivery.includedCount,
                extrasPaid: delivery.extrasPaid,
                unpaidExtras: delivery.unpaidExtras,
                lastSubmissionUlid: delivery.lastSubmissionUlid,
                releaseVersion: delivery.releaseVersion,
                unreleased: delivery.items
                  .filter((item) => !item.released)
                  .map((item) => ({
                    ulid: item.ulid,
                    number: item.number,
                    filename: item.filename,
                    selected: item.selected,
                  })),
              }}
            />
          )}
        </div>
        {canUploadFinals && (
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Mande as editadas com o mesmo nome da foto original (IMG_0042.jpg): elas se juntam
            sozinhas. A que não achar par aparece abaixo para você escolher a foto.
          </p>
        )}
        {!admin.can.deliver && live && (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Peça a um gestor para liberar o download.
          </p>
        )}
        {gallery.status === GalleryStatus.Draft && (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Publique a galeria antes de liberar o download.
          </p>
        )}
      </Card>

      {delivery.releasedCount > 0 && (
        <Card className="flex min-w-0 flex-col gap-2 p-4" data-testid="gallery-zip">
          <h2 className="text-base font-semibold">Arquivo .zip das liberadas</h2>
          {zip === null || zip.status === GalleryDownloadStatus.Expired ? (
            <>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Junte as fotos liberadas num .zip para baixar no computador (fica disponível por 7
                dias).
              </p>
              <div>
                <ActionButton action={prepararZip.bind(null, gallery.ulid)} className="">
                  Preparar .zip
                </ActionButton>
              </div>
            </>
          ) : zip.status === GalleryDownloadStatus.Pending ? (
            <p className="text-sm text-slate-700 dark:text-slate-200" role="status">
              Preparando o .zip ({zip.itemCount === 1 ? '1 foto' : `${zip.itemCount} fotos`}, ~
              {megabytes(zip.estimatedBytes)}). A página atualiza sozinha.
            </p>
          ) : zip.status === GalleryDownloadStatus.Ready ? (
            <div className="flex flex-wrap items-center gap-2">
              <a href={GALLERY_ROUTES.zip(zip.ulid)} className={buttonClasses('primary')} download>
                Baixar .zip ({megabytes(zip.sizeBytes ?? zip.estimatedBytes)})
              </a>
              {zip.expiresAt !== null && (
                <span className="text-xs text-slate-600 dark:text-slate-300">
                  Disponível até {formatIn(zip.expiresAt, 'dd/MM', client.timeZone)}
                </span>
              )}
            </div>
          ) : (
            <>
              <Alert type="error" live={false}>
                {zip.errorMessage ?? GALLERY_MESSAGES.zipFailed}
              </Alert>
              <div>
                <ActionButton action={prepararZip.bind(null, gallery.ulid)} className="">
                  Preparar de novo
                </ActionButton>
              </div>
            </>
          )}
        </Card>
      )}

      {delivery.items.length === 0 ? (
        <Card>
          <EmptyState
            title="Nenhuma foto na galeria"
            action={{ label: 'Ir para Fotos', href: GALLERY_ROUTES.show(gallery.ulid) }}
          >
            Envie as fotos na aba Fotos. Depois da escolha, as editadas entram aqui.
          </EmptyState>
        </Card>
      ) : (
        <>
          <DeliveryList
            title={hasSelection ? 'Escolhidas' : 'Fotos da galeria'}
            items={chosen}
            emptyText={
              hasSelection
                ? 'Nenhuma foto escolhida ainda. Quando a escolha chegar, as fotos aparecem aqui.'
                : 'Nenhuma foto.'
            }
            admin={admin}
          />
          {others.length > 0 && (
            <details className="card min-w-0 p-4">
              <summary className="cursor-pointer text-base font-semibold">
                Outras fotos da galeria ({others.length})
              </summary>
              <div className="mt-3">
                <DeliveryList title={null} items={others} emptyText="" admin={admin} />
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

function DeliveryList({
  title,
  items,
  emptyText,
  admin,
}: {
  title: string | null;
  items: readonly GalleryDeliveryItem[];
  emptyText: string;
  admin: GalleryAdmin;
}) {
  const content =
    items.length === 0 ? (
      <p className="text-sm text-slate-600 dark:text-slate-300">{emptyText}</p>
    ) : (
      <ul
        className="flex flex-col divide-y divide-slate-200 dark:divide-slate-800"
        data-testid="delivery-items"
      >
        {items.map((item) => (
          <DeliveryRow key={item.ulid} item={item} admin={admin} />
        ))}
      </ul>
    );
  if (title === null) {
    return content;
  }
  return (
    <Card className="flex min-w-0 flex-col gap-2 p-4">
      <h2 className="text-base font-semibold">{title}</h2>
      {content}
    </Card>
  );
}

function DeliveryRow({ item, admin }: { item: GalleryDeliveryItem; admin: GalleryAdmin }) {
  const label = `foto ${item.number} (${item.filename})`;
  const status =
    item.finalFilename !== null
      ? `Editada: ${item.finalFilename}`
      : item.hasExternalFinal
        ? 'Link do arquivo final salvo'
        : 'Sem editada: o cliente baixa a original';
  return (
    <li className="flex min-w-0 flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-medium [overflow-wrap:anywhere]">
          <span className="font-mono text-xs text-slate-600 tabular-nums dark:text-slate-300">
            {item.number}
          </span>{' '}
          {item.filename}
        </p>
        <p className="text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
          {status}
        </p>
        <div className="mt-1 flex flex-wrap gap-1">
          {item.released && <Badge classes={GALLERY_NEUTRAL_BADGE}>Liberada</Badge>}
        </div>
      </div>
      {admin.can.manage && admin.gallery.status !== GalleryStatus.Closed && (
        <div className="shrink-0">
          {item.kind === 'video' ? (
            <ActionFormDialog
              triggerLabel="Link do arquivo final"
              title={`Link do vídeo final: ${item.filename}`}
              description="Vídeo maior que 100 MB vai por link (Google Drive, WeTransfer…). Use um link que comece com https://. Deixe vazio para tirar o link."
              action={salvarLinkFinal.bind(null, item.ulid)}
              idPrefix={`link-${item.ulid}`}
              submitLabel="Salvar link"
              fields={[
                { name: A.url, label: 'Link do arquivo final', kind: 'url', maxLength: 2000 },
              ]}
            />
          ) : (
            <FinalFilePicker
              itemUlid={item.ulid}
              itemLabel={label}
              clientUlid={admin.client.ulid}
              hasFinal={item.finalFilename !== null}
            />
          )}
        </div>
      )}
    </li>
  );
}
