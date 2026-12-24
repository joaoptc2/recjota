import type { Metadata } from 'next';
import NextLink from 'next/link';
import { PageHeader } from '@/components/layout/page-header';
import { Badge, Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { listPortalContracts } from '@/server/modules/commercial/contract-public-screens';
import { listPortalQuotes } from '@/server/modules/commercial/queries/portal';
import { requireClientContext } from '@/server/modules/shell/guards';
import {
  COMMERCIAL_ROUTES,
  PORTAL_COMMERCIAL_TABS,
  parsePortalCommercialTab,
  QUOTE_STATUS_BADGES,
} from '@/shared/commercial-view';
import type { QuoteStatus } from '@/shared/enums';
import {
  QUOTE_SCREEN_MESSAGES as M,
  type PortalQuoteStatus,
} from '@/shared/rules/commercial/quote-screens';
import { formatBrl } from '@/shared/rules/money';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** O tom do selo de cada situação (texto sempre junto da cor). */
const BADGE_OF: Readonly<Record<PortalQuoteStatus, QuoteStatus>> = Object.freeze({
  open: 'sent',
  accepted: 'accepted',
  declined: 'declined',
  expired: 'expired',
  canceled: 'canceled',
  superseded: 'draft',
});

/** Título da aba: "Contratos — {cliente}" (layout do portal), ou o do 403 (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireClientContext();
  return titleOrHttpInterrupt(
    () => listPortalQuotes(ctx),
    () => M.portalTitle,
  );
}

/**
 * `/portal/contratos` — "Contratos" (ESPEC-FASES-2-4, G.2.7 e A.18; passo C11a): abas
 * "Orçamentos" e "Contratos". Orçamentos: os enviados ao cliente, do mais novo, com situação
 * (texto e cor), valor, data e o caminho para a página de cada um. A aba Contratos chega no passo
 * C11b (por ora, o estado vazio que diz o que acontece). Só o client_admin; o client_viewer recebe
 * 403 pela policy. Nada de token, IP, hash ou trilha.
 */
export default async function PortalContractsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const ctx = await requireClientContext();
  const query = await searchParams;
  const tab = parsePortalCommercialTab(Array.isArray(query.aba) ? query.aba[0] : query.aba);
  const rows = await withPageErrors(() => listPortalQuotes(ctx));
  const contracts = tab === 'contratos' ? await withPageErrors(() => listPortalContracts(ctx)) : [];

  return (
    <>
      <PageHeader variant="portal" title={M.portalTitle} subtitle={M.portalSubtitle} />
      <nav
        aria-label={M.portalTitle}
        className="mt-5 flex gap-2"
        data-testid="portal-commercial-tabs"
      >
        {PORTAL_COMMERCIAL_TABS.map((key) => {
          const active = key === tab;
          return (
            <NextLink
              key={key}
              href={COMMERCIAL_ROUTES.portal(key)}
              aria-current={active ? 'page' : undefined}
              className={
                active
                  ? 'inline-flex min-h-11 items-center rounded-full bg-slate-950 px-4 text-sm font-semibold text-slate-50 dark:bg-slate-50 dark:text-slate-950'
                  : 'inline-flex min-h-11 items-center rounded-full border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-900'
              }
            >
              {M.portalTabs[key]}
            </NextLink>
          );
        })}
      </nav>
      {tab === 'contratos' ? (
        contracts.length === 0 ? (
          <Card className="mt-5" data-testid="portal-contracts-empty">
            <EmptyState title={M.portalContractsEmptyTitle}>{M.portalContractsEmpty}</EmptyState>
          </Card>
        ) : (
          <ul className="mt-5 space-y-3" data-testid="portal-contracts">
            {contracts.map((row) => (
              <li key={row.ulid}>
                <NextLink
                  href={row.href}
                  prefetch={false}
                  className="card flex min-w-0 flex-col gap-2 p-4 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand-600 sm:flex-row sm:items-start sm:justify-between dark:hover:bg-slate-900"
                  data-testid="portal-contract-row"
                >
                  <span className="min-w-0">
                    <span className="eyebrow block">CONTRATO {row.number}</span>
                    <span className="mt-1 block font-medium [overflow-wrap:anywhere]">
                      {row.title}
                    </span>
                    <span className="mt-0.5 block text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">
                      {[row.clientName, row.dateLine].filter((part) => part !== null).join(' · ')}
                    </span>
                  </span>
                  <Badge
                    classes={
                      QUOTE_STATUS_BADGES[
                        row.status === 'signed'
                          ? 'accepted'
                          : row.status === 'canceled'
                            ? 'canceled'
                            : 'sent'
                      ]
                    }
                    className="shrink-0 self-start"
                  >
                    {row.statusLabel}
                  </Badge>
                </NextLink>
              </li>
            ))}
          </ul>
        )
      ) : rows.length === 0 ? (
        <Card className="mt-5" data-testid="portal-quotes-empty">
          <EmptyState title={M.portalEmptyTitle}>{M.portalEmpty}</EmptyState>
        </Card>
      ) : (
        <ul className="mt-5 space-y-3" data-testid="portal-quotes">
          {rows.map((row) => (
            <li key={row.ulid}>
              <NextLink
                href={row.href}
                prefetch={false}
                className="card flex min-w-0 flex-col gap-2 p-4 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand-600 sm:flex-row sm:items-start sm:justify-between dark:hover:bg-slate-900"
                data-testid="portal-quote-row"
              >
                <span className="min-w-0">
                  <span className="eyebrow block">ORÇAMENTO {row.number}</span>
                  <span className="mt-1 block font-medium [overflow-wrap:anywhere]">
                    {row.title}
                  </span>
                  <span className="mt-0.5 block text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">
                    {row.clientName !== null && `${row.clientName} · `}
                    {formatBrl(row.totalOnceCents)}
                    {row.totalMonthlyCents > 0 && ` + ${formatBrl(row.totalMonthlyCents)}/mês`}
                    {row.dateLine !== null && ` · ${row.dateLine}`}
                  </span>
                </span>
                <Badge
                  classes={QUOTE_STATUS_BADGES[BADGE_OF[row.status]]}
                  className="shrink-0 self-start"
                >
                  {row.statusLabel}
                </Badge>
              </NextLink>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
