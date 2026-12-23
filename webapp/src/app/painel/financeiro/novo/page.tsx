import type { Metadata } from 'next';
import { lancarTitulo } from '@/app/_actions/finance';
import { NewEntryForm } from '@/components/finance/entry-form';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Card } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadNewEntryPage } from '@/server/modules/finance/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import { FINANCE_ROUTES } from '@/shared/finance-view';

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Query;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadNewEntryPage(ctx, query),
    (page) =>
      page.direction === 'receivable' ? T.newEntryReceivableTitle : T.newEntryPayableTitle,
  );
}

/**
 * `/painel/financeiro/novo?tipo=receber|pagar` (ESPEC-FASES-2-4, H.2.2-C): lançamento único ou
 * parcelado, com a prévia das parcelas. Só owner e admin (`finance.manage`); o gestor → 403.
 */
export default async function NewEntryPage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const page = await withPageErrors(() => loadNewEntryPage(ctx, query));
  const receivable = page.direction === 'receivable';
  return (
    <>
      <BackLink href={receivable ? FINANCE_ROUTES.receivables() : FINANCE_ROUTES.payables()}>
        {receivable ? T.backToReceivables : T.backToPayables}
      </BackLink>
      <PageHeader
        title={receivable ? T.newEntryReceivableTitle : T.newEntryPayableTitle}
        titleOnMobile
        className="mt-2"
      />
      <Card className="mt-4 p-4 sm:p-6">
        <NewEntryForm
          action={lancarTitulo}
          direction={page.direction}
          today={page.today}
          clients={page.clients}
          clientUlid={page.clientUlid}
          categories={page.categories.map((category) => ({
            ulid: category.ulid,
            name: category.name,
            kind: category.kind,
          }))}
          accounts={page.accounts}
        />
      </Card>
    </>
  );
}
