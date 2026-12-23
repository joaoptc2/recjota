import type { Metadata } from 'next';
import { arquivarServico, salvarServico } from '@/app/_actions/commercial';
import { CatalogItemForm } from '@/components/commercial/catalog-form';
import { ActionButton, PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Badge, Card } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadCatalogItemPage } from '@/server/modules/commercial/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { BillingKind } from '@/shared/enums/billing-kind';
import { ServiceUnit } from '@/shared/enums/service-unit';
import { defaultLicenseTerms } from '@/shared/rules/commercial/license';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { centsToInput } from '@/shared/rules/money';

type Params = Promise<{ ulid: string }>;

const C = COMMERCIAL_SCREEN_MESSAGES.catalog;

/** Título da aba: o nome do serviço, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(
    () => loadCatalogItemPage(ctx, ulid),
    (item) => item.fields.name,
  );
}

/**
 * `/painel/comercial/catalogo/[ulid]` (ESPEC-FASES-2-4, G.2.1, item 3, e G.6): o serviço do
 * catálogo. Quem configura (owner e admin) edita e arquiva ("Serviço arquivado. Os orçamentos que
 * já o usam não mudam."); o gestor só lê. Arquivado fica só leitura. ULID inexistente → 404.
 */
export default async function CatalogItemPage({ params }: { params: Params }) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const item = await withPageErrors(() => loadCatalogItemPage(ctx, ulid));
  const back = COMMERCIAL_ROUTES.hub({ aba: 'catalogo' });
  const initial = item.fields;

  return (
    <>
      <BackLink href={back}>Catálogo</BackLink>
      <PageFeedbackProvider>
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <PageHeader titleOnMobile title={initial.name} />
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Badge>{ServiceUnit.label(initial.unit)}</Badge>
              <Badge>{BillingKind.label(initial.billing)}</Badge>
              {item.archived && <Badge>{C.archivedBadge}</Badge>}
            </div>
          </div>
          {item.canManage && (
            <ActionButton
              action={arquivarServico.bind(null, item.ulid, item.lockVersion)}
              confirm={C.archiveConfirm(initial.name)}
              confirmLabel="Arquivar"
              pendingLabel="Arquivando…"
              className=""
            >
              Arquivar
            </ActionButton>
          )}
        </div>
        <div className="mt-4 lg:mt-6">
          {item.canManage ? (
            <Card className="p-4 sm:p-6">
              <CatalogItemForm
                action={salvarServico.bind(null, item.ulid)}
                initial={initial}
                license={item.licenseDefaults ?? defaultLicenseTerms()}
                lockVersion={item.lockVersion}
                submitLabel="Salvar serviço"
                cancelHref={back}
              />
            </Card>
          ) : (
            <Card className="p-4 sm:p-6" data-testid="catalog-item-readonly">
              <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">
                {item.archived
                  ? 'Serviço arquivado: não aparece mais em "Adicionar do catálogo". Os orçamentos que já o usam não mudam.'
                  : COMMERCIAL_SCREEN_MESSAGES.hub.catalogReadOnly}
              </p>
              <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-slate-500 dark:text-slate-400">Preço padrão</dt>
                  <dd className="text-slate-900 dark:text-slate-100">
                    {initial.defaultPrice === '' || initial.defaultPrice === centsToInput(0)
                      ? C.zeroPrice
                      : `R$ ${initial.defaultPrice}`}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 dark:text-slate-400">Rodadas incluídas</dt>
                  <dd className="text-slate-900 dark:text-slate-100">
                    {initial.includedRevisionRounds || 'Não informado'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 dark:text-slate-400">Prazo (dias úteis)</dt>
                  <dd className="text-slate-900 dark:text-slate-100">
                    {initial.deliveryBusinessDays || 'Não informado'}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-slate-500 dark:text-slate-400">Descrição</dt>
                  <dd className="whitespace-pre-line text-slate-900 [overflow-wrap:anywhere] dark:text-slate-100">
                    {initial.description || 'Sem descrição'}
                  </dd>
                </div>
              </dl>
            </Card>
          )}
        </div>
      </PageFeedbackProvider>
    </>
  );
}
