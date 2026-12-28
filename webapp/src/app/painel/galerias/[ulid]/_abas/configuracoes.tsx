import {
  apagarFotosAgora,
  encerrarGaleria,
  excluirGaleria,
  guardarAteEuExcluir,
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
import { Checkbox, Field, Select } from '@/components/ui/form';
import type { GalleryPackagesView } from '@/server/modules/galleries/pages';
import type { GalleryAdmin } from '@/server/modules/galleries/queries';
import { GalleryStatus } from '@/shared/enums';
import { formatIn, timezoneLabel } from '@/shared/rules/datetime';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { centsToInput } from '@/shared/rules/money';
import { GALLERY_ACTION_FIELDS as A } from '@/shared/schemas/galleries';

const PURGE_SCOPE_LABELS = {
  all: 'Todas as fotos da galeria',
  raw: 'Só as fotos que não foram entregues (brutos e não escolhidas)',
  delivered: 'Só as fotos entregues ao cliente',
} as const;

/**
 * Quadro **Tempo de guarda** (ESPEC-FASE-5, G.5): a linha com as datas de apagar, **Guardar até eu
 * excluir** (liga e desliga) e **Apagar fotos agora** (só encerrada, título digitado, o que apagar).
 * Os botões são de quem tem `galleries.purge` (owner e admin); o caso de uso confere de novo.
 */
function RetentionCard({ admin }: { admin: GalleryAdmin }) {
  const { gallery, retention } = admin;
  const closed = gallery.status === GalleryStatus.Closed;
  const fullyPurged = retention.rawPurged && retention.deliveredPurged;
  const scopes = (['all', 'raw', 'delivered'] as const).filter((scope) =>
    scope === 'all'
      ? !retention.rawPurged && !retention.deliveredPurged
      : scope === 'raw'
        ? !retention.rawPurged
        : !retention.deliveredPurged,
  );
  return (
    <Card
      className="flex min-w-0 scroll-mt-24 flex-col gap-3 p-4 sm:p-6"
      id="tempo-de-guarda"
      data-testid="gallery-retention"
    >
      <h2 className="text-base font-semibold">Tempo de guarda</h2>
      <p
        className="text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200"
        data-testid="gallery-retention-line"
      >
        {retention.line}
      </p>
      {admin.can.purge ? (
        // A mesma árvore antes e depois de apagar: o diálogo fica montado (só o botão some) para o
        // aviso "N fotos apagadas do servidor." chegar ao topo junto com a página relida.
        <div className={fullyPurged ? 'contents' : 'flex flex-wrap gap-2'}>
          {!fullyPurged && (
            <ActionButton
              action={guardarAteEuExcluir.bind(null, gallery.ulid, !retention.hold)}
              className=""
            >
              {retention.hold ? 'Desligar Guardar até eu excluir' : 'Guardar até eu excluir'}
            </ActionButton>
          )}
          {closed && (
            <ActionFormDialog
              triggerLabel="Apagar fotos agora"
              triggerVariant="danger"
              triggerClassName=""
              hideTrigger={fullyPurged}
              title="Apagar fotos agora"
              description={GALLERY_MESSAGES.purgeWarning}
              action={apagarFotosAgora.bind(null, gallery.ulid)}
              idPrefix="apagar-fotos"
              submitLabel="Apagar fotos"
              submitVariant="danger"
              pendingLabel="Apagando…"
              testId="purge-gallery-form"
              fields={[
                {
                  name: A.confirmTitle,
                  label: `Digite o título da galeria para confirmar: ${gallery.title}`,
                  required: true,
                },
              ]}
            >
              <Field id="apagar-fotos-escopo" label="O que apagar">
                <Select
                  id="apagar-fotos-escopo"
                  name={A.purgeScope}
                  defaultValue={scopes[0]}
                  className="w-full"
                >
                  {scopes.map((scope) => (
                    <option key={scope} value={scope}>
                      {PURGE_SCOPE_LABELS[scope]}
                    </option>
                  ))}
                </Select>
              </Field>
            </ActionFormDialog>
          )}
        </div>
      ) : (
        !fullyPurged && (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Para guardar ou apagar as fotos desta galeria, peça ao proprietário ou a um admin.
          </p>
        )
      )}
      {admin.can.purge && !closed && !fullyPurged && (
        <p className="text-xs text-slate-600 dark:text-slate-300">
          {GALLERY_MESSAGES.purgeNeedsClosed}
        </p>
      )}
    </Card>
  );
}

/**
 * Aba **Configurações** (F.2.1-A/C/D/I): os dados da galeria (o mesmo formulário da criação, com a
 * versão lida; o modo só muda no rascunho e o pacote só depois de reabrir), a **Marca d'água**
 * com a prévia numa foto da galeria, **Acesso** (o PIN) e, por último, **Encerrar galeria**,
 * **Reativar** e **Excluir galeria** (só rascunho ou encerrada, com o título digitado; com
 * `galleries.purge`, a caixa "Apagar também da biblioteca as fotos que não estão em post"). Antes,
 * o quadro **Tempo de guarda** (G.5).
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

      <RetentionCard admin={admin} />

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
              >
                {admin.can.purge && (
                  <div className="flex flex-col gap-1">
                    <Checkbox
                      id="excluir-apagar-fotos"
                      name={A.alsoPurgeMedia}
                      label={GALLERY_MESSAGES.deleteAlsoPurge}
                    />
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      {GALLERY_MESSAGES.deleteAlsoPurgeHint}
                    </p>
                  </div>
                )}
              </ActionFormDialog>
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
