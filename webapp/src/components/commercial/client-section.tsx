import NextLink from 'next/link';
import { Badge, EmptyState } from '@/components/ui/display';
import {
  COMMERCIAL_ROUTES,
  CONTRACT_STATUS_BADGES,
  QUOTE_STATUS_BADGES,
  quoteTotalLines,
} from '@/shared/commercial-view';
import { ContractStatus } from '@/shared/enums/contract-status';
import { QuoteStatus } from '@/shared/enums/quote-status';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';

const S = COMMERCIAL_SCREEN_MESSAGES.clientSection;

export interface ClientCommercialData {
  quotes: ReadonlyArray<{
    ulid: string;
    numberLabel: string;
    version: number;
    title: string;
    status: QuoteStatus;
    totalOnceCents: number;
    totalMonthlyCents: number;
  }>;
  contracts: ReadonlyArray<{
    ulid: string;
    numberLabel: string;
    title: string;
    status: ContractStatus;
  }>;
}

const ROW =
  'flex min-w-0 flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 dark:hover:bg-slate-800';

/**
 * Seção "Comercial" da página do cliente (ESPEC-FASES-2-4, G.6): os últimos orçamentos (número,
 * versão, situação e total) e contratos do cliente, com o atalho para o hub. Só para quem vê o
 * Comercial (owner, admin, gestor); a leitura já veio filtrada pela policy.
 */
export function ClientCommercialSection({ data }: { data: ClientCommercialData }) {
  const empty = data.quotes.length === 0 && data.contracts.length === 0;
  return (
    <section
      className="card min-w-0 lg:col-span-3"
      aria-labelledby="comercial-cliente"
      data-testid="client-commercial"
    >
      <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 id="comercial-cliente" className="text-sm font-semibold">
          {S.title}
        </h2>
        <NextLink
          href={COMMERCIAL_ROUTES.hub()}
          prefetch={false}
          className="text-xs font-medium text-brand-700 underline underline-offset-2 dark:text-brand-300"
        >
          {S.openHub}
        </NextLink>
      </header>
      {empty ? (
        <EmptyState title="Nada no Comercial ainda">{S.empty}</EmptyState>
      ) : (
        <div className="grid min-w-0 grid-cols-1 lg:grid-cols-2">
          <div className="min-w-0">
            <h3 className="px-4 pt-3 text-xs font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400">
              {S.quotes}
            </h3>
            {data.quotes.length === 0 ? (
              <p className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
                Nenhum orçamento para este cliente.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.quotes.map((quote) => {
                  const totals = quoteTotalLines(quote);
                  return (
                    <li key={quote.ulid} className="min-w-0">
                      <NextLink
                        href={COMMERCIAL_ROUTES.quote(quote.ulid)}
                        prefetch={false}
                        className={ROW}
                      >
                        <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
                          <span className="font-mono font-medium">
                            {quote.numberLabel} · v{quote.version}
                          </span>
                          <span className="block text-xs text-slate-500 dark:text-slate-400">
                            {totals.total}
                            {totals.monthly !== null ? ` ${totals.monthly}` : ''}
                          </span>
                        </span>
                        <Badge classes={QUOTE_STATUS_BADGES[quote.status]}>
                          {QuoteStatus.label(quote.status)}
                        </Badge>
                      </NextLink>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div className="min-w-0">
            <h3 className="px-4 pt-3 text-xs font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400">
              {S.contracts}
            </h3>
            {data.contracts.length === 0 ? (
              <p className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
                Nenhum contrato para este cliente.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.contracts.map((contract) => (
                  <li key={contract.ulid} className="min-w-0">
                    <NextLink
                      href={COMMERCIAL_ROUTES.contract(contract.ulid)}
                      prefetch={false}
                      className={ROW}
                    >
                      <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
                        <span className="font-mono font-medium">{contract.numberLabel}</span>
                        {contract.title !== '' && (
                          <span className="block text-xs text-slate-500 dark:text-slate-400">
                            {contract.title}
                          </span>
                        )}
                      </span>
                      <Badge classes={CONTRACT_STATUS_BADGES[contract.status]}>
                        {ContractStatus.label(contract.status)}
                      </Badge>
                    </NextLink>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
