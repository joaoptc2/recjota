import type { Metadata } from 'next';
import { criarOrcamento } from '@/app/_actions/commercial-documents';
import { NewQuoteForm } from '@/components/commercial/quote/new-quote-form';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadNewQuotePage } from '@/server/modules/commercial/quote-screens';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { QUOTE_EDITOR_MESSAGES as M } from '@/shared/rules/commercial/agency-screens';

type Query = Promise<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** Título da aba, ou o do 403 quando o papel não cria orçamento (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Query;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadNewQuotePage(ctx, { cliente: first(query.cliente), contato: first(query.contato) }),
    () => M.newTitle,
  );
}

/**
 * `/painel/comercial/orcamentos/novo` (ESPEC-FASES-2-4, G.2.2 item 3; passo C10b): para quem é e
 * o título. Abrir a página não cria nada; o rascunho nasce no envio e o servidor leva ao editor.
 * `?cliente=` ou `?contato=` já deixa a parte escolhida (vindo da página do cliente ou do contato).
 */
export default async function NewQuotePage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const page = await withPageErrors(() =>
    loadNewQuotePage(ctx, { cliente: first(query.cliente), contato: first(query.contato) }),
  );
  const empty = page.clients.length === 0 && page.leads.length === 0;
  return (
    <>
      <BackLink href={COMMERCIAL_ROUTES.hub()}>Orçamentos</BackLink>
      <PageHeader titleOnMobile title={M.newTitle} subtitle={M.newSubtitle} />
      <Card className="mt-4 max-w-xl p-4 sm:p-6">
        {empty ? (
          <EmptyState title="Ninguém para orçar ainda">{M.newPartyNone}</EmptyState>
        ) : (
          <NewQuoteForm
            action={criarOrcamento}
            clients={page.clients}
            leads={page.leads}
            selected={page.selected}
          />
        )}
      </Card>
    </>
  );
}
