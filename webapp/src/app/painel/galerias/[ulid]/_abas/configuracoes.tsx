import {
  encerrarGaleria,
  excluirGaleria,
  reativarGaleria,
  salvarConfiguracoesGaleria,
  salvarMarcaDaguaGaleria,
} from '@/app/_actions/galleries';
import { ActionButton } from '@/components/feedback/page-feedback';
import { ActionFormDialog } from '@/components/galleries/admin/action-form-dialog';
import { GalleryForm } from '@/components/galleries/admin/gallery-form';
import { PinControls } from '@/components/galleries/admin/pin-controls';
import { WatermarkForm } from '@/components/galleries/admin/watermark-form';
import { Alert, Card } from '@/components/ui/display';
import type { GalleryPackagesView } from '@/server/modules/galleries/pages';
import type { GalleryAdmin } from '@/server/modules/galleries/queries';
import { GalleryStatus } from '@/shared/enums';
import { formatIn, timezoneLabel } from '@/shared/rules/datetime';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { centsToInput } from '@/shared/rules/money';
import { GALLERY_ACTION_FIELDS as A } from '@/shared/schemas/galleries';

/**
 * Aba **Configurações** (F.2.1-A/C/D/I): os dados da galeria (o mesmo formulário da criação, com a
 * versão lida; o modo só muda no rascunho e o pacote só depois de reabrir), a **Marca d'água**
 * com a prévia numa foto da galeria, **Acesso** (o PIN) e, por último, **Encerrar galeria**,
 * **Reativar** e **Excluir galeria** (só rascunho ou encerrada, com o título digitado).
 */
export function SettingsTab({
  admin,
  watermarkLogo,
  packages,
}: {
  admin: GalleryAdmin;
  watermarkLogo: { sha256: string } | null;
  /** Campo "Pacote" e o pacote congelado (ESPEC-FASE-5, G5-D3/D4). */
  packages: GalleryPackagesView;
}) {
  const { gallery, client } = admin;
  const tz = client.timeZone;
  const packageLocked =
    gallery.status === GalleryStatus.Submitted || gallery.status === GalleryStatus.Delivered;
  const previewItem = admin.items.find((item) => item.kind === 'photo');
  const closed = gallery.status === GalleryStatus.Closed;
  const deletable = gallery.status === GalleryStatus.Draft || closed;
  const expired = admin.time.expired;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card className="flex min-w-0 flex-col gap-3 p-4 sm:p-6">
        <h2 className="text-base font-semibold">Dados da galeria</h2>
        {packages.frozenLabel !== null && (
          <p
            className="text-sm text-slate-700 dark:text-slate-200"
            data-testid="gallery-frozen-package"
          >
            Pacote: <span className="font-medium">{packages.frozenLabel}</span>
          </p>
        )}
        {admin.can.manage ? (
          <GalleryForm
            action={salvarConfiguracoesGaleria.bind(null, gallery.ulid)}
            timeZoneLabel={timezoneLabel(tz)}
            submitLabel="Salvar configurações"
            modeLocked={gallery.status !== GalleryStatus.Draft}
            contractOffers={packages.contractOffers}
            packageOffers={packages.packageOffers}
            currentPackage={packages.currentPackage}
            catalogHref={packages.catalogHref}
            packageLockedNote={
              packageLocked
                ? GALLERY_MESSAGES.packageLocked(gallery.includedCount, gallery.extraPriceCents)
                : null
            }
            initial={{
              title: gallery.title,
              mode: gallery.mode,
              sessionDate: gallery.sessionDate ?? '',
              includedCount: gallery.includedCount === null ? '' : String(gallery.includedCount),
              allowExtras: gallery.allowExtras,
              extraPrice:
                gallery.extraPriceCents === null ? '' : centsToInput(gallery.extraPriceCents),
              dueLocal:
                gallery.selectionDueAt === null
                  ? ''
                  : formatIn(gallery.selectionDueAt, "yyyy-MM-dd'T'HH:mm", tz),
              package: packages.currentPackage.value,
              expiresOn:
                gallery.expiresAt === null ? '' : formatIn(gallery.expiresAt, 'yyyy-MM-dd', tz),
              containsPatients: gallery.containsPatients,
              message: gallery.message ?? '',
              lockVersion: gallery.lockVersion,
            }}
          />
        ) : (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Você pode ver esta galeria, mas não mudar os dados dela. Peça a um gestor.
          </p>
        )}
      </Card>

      <Card className="flex min-w-0 flex-col gap-3 p-4 sm:p-6">
        <h2 className="text-base font-semibold">Marca d'água</h2>
        <Alert type="info" live={false}>
          {GALLERY_MESSAGES.watermarkWarning}
        </Alert>
        {admin.can.manage ? (
          <WatermarkForm
            action={salvarMarcaDaguaGaleria.bind(null, gallery.ulid)}
            initial={gallery.watermark}
            onGrid={gallery.watermarkOnGrid}
            lockVersion={gallery.lockVersion}
            logo={watermarkLogo}
            preview={
              previewItem === undefined
                ? null
                : { galleryUlid: gallery.ulid, itemUlid: previewItem.ulid }
            }
            submitLabel="Salvar marca d'água"
            note="Ao salvar, as prévias são refeitas em poucos minutos; enquanto isso, o cliente vê as anteriores."
          />
        ) : (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Peça a um gestor para mudar a marca d'água.
          </p>
        )}
      </Card>

      <Card className="flex min-w-0 scroll-mt-24 flex-col gap-3 p-4 sm:p-6" id="acesso">
        <h2 className="text-base font-semibold">Acesso</h2>
        <PinControls
          galleryUlid={gallery.ulid}
          hasPin={gallery.hasPin}
          required={gallery.containsPatients}
          canShare={admin.can.share}
        />
      </Card>

      {(admin.can.share || admin.can.delete) && (
        <Card className="flex min-w-0 flex-col gap-3 p-4 sm:p-6" data-testid="gallery-lifecycle">
          <h2 className="text-base font-semibold">Encerrar, reativar e excluir</h2>
          <div className="flex flex-wrap gap-2">
            {admin.can.share && !closed && gallery.status !== GalleryStatus.Draft && (
              <ActionButton
                action={encerrarGaleria.bind(null, gallery.ulid)}
                confirm="Encerrar a galeria? O link e o portal passam a mostrar que ela não está mais disponível. Dá para reativar depois."
                confirmLabel="Encerrar galeria"
                className=""
              >
                Encerrar galeria
              </ActionButton>
            )}
            {admin.can.share && closed && (
              <ActionFormDialog
                triggerLabel="Reativar"
                triggerClassName=""
                title="Reativar a galeria"
                description={
                  expired
                    ? GALLERY_MESSAGES.reactivateNeedsExpiry
                    : 'Os links voltam a abrir. Se quiser, mude até quando a galeria fica disponível.'
                }
                action={reativarGaleria.bind(null, gallery.ulid)}
                idPrefix="reativar"
                submitLabel="Reativar galeria"
                submitVariant="primary"
                fields={[
                  {
                    name: A.expiresOn,
                    label: expired ? 'Disponível até' : 'Disponível até (opcional)',
                    kind: 'date',
                    required: expired,
                    hint: `Data no fuso do cliente (${timezoneLabel(tz)}).`,
                  },
                ]}
              />
            )}
            {admin.can.delete && deletable && (
              <ActionFormDialog
                triggerLabel="Excluir galeria"
                triggerVariant="danger"
                triggerClassName=""
                title="Excluir galeria"
                description={GALLERY_MESSAGES.deleteWarning}
                action={excluirGaleria.bind(null, gallery.ulid)}
                idPrefix="excluir"
                submitLabel="Excluir galeria"
                submitVariant="danger"
                pendingLabel="Excluindo…"
                testId="delete-gallery-form"
                fields={[
                  {
                    name: A.confirmTitle,
                    label: `Digite o título da galeria para confirmar: ${gallery.title}`,
                    required: true,
                  },
                ]}
              />
            )}
          </div>
          {admin.can.delete && !deletable && (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {GALLERY_MESSAGES.deleteNeedsClosed}
            </p>
          )}
        </Card>
      )}
    </div>
  );
}
