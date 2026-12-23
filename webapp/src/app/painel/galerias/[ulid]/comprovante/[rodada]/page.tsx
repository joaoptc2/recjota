import type { Metadata } from 'next';
import { PrintButton } from '@/components/galleries/admin/print-button';
import { BackLink } from '@/components/layout/back-link';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadGalleryReceiptPage } from '@/server/modules/galleries/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { formatBrl } from '@/shared/rules/money';

type Params = Promise<{ ulid: string; rodada: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid, rodada } = await params;
  return titleOrHttpInterrupt(
    () => loadGalleryReceiptPage(ctx, ulid, rodada),
    (receipt) => `Comprovante · ${receipt.galleryTitle}`,
  );
}

/**
 * Comprovante de uma rodada da escolha (ESPEC-FASES-2-4, F.6.1): quem enviou, quando, por onde,
 * as fotos (número e nome), as extras e o código do comprovante (SHA-256 do registro imutável).
 * "Imprimir ou salvar em PDF" usa o diálogo do navegador; na impressão só o comprovante aparece
 * (a navegação do painel some). `gallerySubmissionPolicy.view` (cliente alheio → 403, rodada que
 * não existe → 404). Nada de IP nem de navegador na tela.
 */
export default async function GalleryReceiptPage({ params }: { params: Params }) {
  const ctx = await requireAgencyContext();
  const { ulid, rodada } = await params;
  const receipt = await withPageErrors(() => loadGalleryReceiptPage(ctx, ulid, rodada));
  return (
    <>
      <div className="print:hidden">
        <BackLink href={GALLERY_ROUTES.show(ulid, 'escolha')}>{receipt.galleryTitle}</BackLink>
      </div>
      <article
        className="mx-auto flex max-w-3xl min-w-0 flex-col gap-5 print:max-w-none print:text-black"
        data-testid="gallery-receipt"
      >
        <header className="flex min-w-0 flex-col gap-1">
          <p className="eyebrow">COMPROVANTE DA ESCOLHA · RODADA {receipt.round}</p>
          <h1 className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere] lg:text-2xl">
            {receipt.galleryTitle}
          </h1>
          <p className="text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300 print:text-black">
            {receipt.clientName}
          </p>
        </header>

        <dl className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-slate-600 dark:text-slate-300 print:text-black">Enviada por</dt>
            <dd className="font-medium [overflow-wrap:anywhere]">
              {receipt.submittedByName}
              {receipt.submittedByEmail === null ? '' : ` (${receipt.submittedByEmail})`}
            </dd>
          </div>
          <div>
            <dt className="text-slate-600 dark:text-slate-300 print:text-black">Quando</dt>
            <dd className="font-medium">{receipt.submittedAtLabel}</dd>
          </div>
          <div>
            <dt className="text-slate-600 dark:text-slate-300 print:text-black">Por onde</dt>
            <dd className="font-medium">{receipt.channelLabel}</dd>
          </div>
          <div>
            <dt className="text-slate-600 dark:text-slate-300 print:text-black">
              Fotos escolhidas
            </dt>
            <dd className="font-medium">
              {receipt.itemCount}
              {receipt.extraCount > 0
                ? ` (${receipt.extraCount} ${receipt.extraCount === 1 ? 'extra' : 'extras'}: ${formatBrl(receipt.extraTotalCents)})`
                : ''}
            </dd>
          </div>
          {receipt.extrasPaidLabel !== null && (
            <div className="sm:col-span-2">
              <dt className="text-slate-600 dark:text-slate-300 print:text-black">Extras</dt>
              <dd className="font-medium">{receipt.extrasPaidLabel}</dd>
            </div>
          )}
          {receipt.reopenedLabel !== null && (
            <div className="sm:col-span-2">
              <dt className="text-slate-600 dark:text-slate-300 print:text-black">Reabertura</dt>
              <dd className="font-medium [overflow-wrap:anywhere]">{receipt.reopenedLabel}</dd>
            </div>
          )}
        </dl>

        <section className="min-w-0">
          <h2 className="text-base font-semibold">Fotos</h2>
          <ol className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2 print:grid-cols-3">
            {receipt.items.map((item) => (
              <li key={item.itemUlid} className="flex min-w-0 gap-2 break-inside-avoid">
                <span className="w-10 shrink-0 text-right font-mono tabular-nums">
                  {item.number}
                </span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{item.filename}</span>
              </li>
            ))}
          </ol>
        </section>

        <footer className="min-w-0 border-t border-slate-200 pt-3 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300 print:text-black">
          <p>Código do comprovante (não muda depois de enviado):</p>
          <p className="mt-1 font-mono break-all">{receipt.snapshotSha256}</p>
        </footer>

        <div className="print:hidden">
          <PrintButton />
        </div>
      </article>
    </>
  );
}
