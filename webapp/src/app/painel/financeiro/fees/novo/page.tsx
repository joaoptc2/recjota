import type { Metadata } from 'next';
import { criarFeeMensal } from '@/app/_actions/finance';
import { NewFeeForm } from '@/components/finance/finance-forms';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Card } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadNewFeePage } from '@/server/modules/finance/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { FINANCE_SCREEN_ROUTES, FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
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
    () => loadNewFeePage(ctx, query),
    () => T.feeNewTitle,
  );
}

/**
 * `/painel/financeiro/fees/novo[?cliente=]` (ESPEC-FASES-2-4, H.2.2-B): **Novo fee mensal**, com a
 * prévia "Vão ser criadas agora: jan/2027 (vence 10/01/2027)…" da mesma função da rotina diária.
 * Só owner e admin (`finance.manage`).
 */
export default async function NewFeePage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const page = await withPageErrors(() => loadNewFeePage(ctx, query));
  const fee = page.categories.find((category) => category.isSystem);
  return (
    <>
      <BackLink
        href={
          page.clientUlid !== null
            ? FINANCE_SCREEN_ROUTES.clientFinance(page.clientUlid)
            : FINANCE_ROUTES.fees
        }
      >
        {page.clientUlid !== null ? 'Voltar para o cliente' : 'Voltar para Fee mensal'}
      </BackLink>
      <PageHeader title={T.feeNewTitle} titleOnMobile className="mt-2" />
      <Card className="mt-4 p-4 sm:p-6">
        <NewFeeForm
          action={criarFeeMensal}
          today={page.today}
          clients={page.clients}
          clientUlid={page.clientUlid}
          categories={page.categories.map((category) => ({
            ulid: category.ulid,
            name: category.name,
          }))}
          accounts={page.accounts.map((account) => ({ ulid: account.ulid, name: account.name }))}
          defaultCategoryUlid={fee?.ulid ?? page.categories[0]?.ulid ?? null}
        />
      </Card>
    </>
  );
}
