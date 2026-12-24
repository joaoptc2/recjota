import { Download } from 'lucide-react';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { PageHeader } from '@/components/layout/page-header';
import { LinkButton } from '@/components/ui/button';
import { Badge, Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { portalPayments } from '@/server/modules/finance/queries';
import { requireClientContext } from '@/server/modules/shell/guards';
import {
  PORTAL_EMPTY_TITLES,
  portalTabLabel,
  PAYMENT_SCREEN_TEXT as T,
} from '@/shared/finance-payment-screens';
import {
  FINANCE_DISPLAY_STATUS_BADGES,
  FINANCE_EMPTY_STATES,
  FINANCE_PORTAL_TAB_LABELS,
  FINANCE_PORTAL_TABS,
  FINANCE_ROUTES,
  type FinancePortalPaymentCard,
  type FinancePortalTab,
} from '@/shared/finance-view';
import { formatBrl } from '@/shared/rules/money';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const EMPTY_TEXT: Readonly<Record<FinancePortalTab, string>> = Object.freeze({
  aberto: FINANCE_EMPTY_STATES.portalOpen,
  pagos: FINANCE_EMPTY_STATES.portalPaid,
  notas: FINANCE_EMPTY_STATES.portalInvoices,
});

/** Título da aba: "Pagamentos — {cliente}" (layout do portal), ou o do 403 (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireClientContext();
  return titleOrHttpInterrupt(
    () => portalPayments(ctx),
    () => T.portalTitle,
  );
}

/**
 * `/portal/pagamentos` — "Pagamentos" (ESPEC-FASES-2-4, H.2.6 e A.18; passo F4-12): abas **Em
 * aberto** (pelo vencimento, cada cartão com **Pagar com Pix**), **Pagos** (12 meses, com a data e a
 * nota) e **Notas fiscais** (emitidas e visíveis, com o PDF). Vazios dizem o que acontece a seguir.
 * Só o client_admin (`finance.portal`); o client_viewer recebe 403 pela policy. Nada técnico.
 */
export default async function PortalPaymentsPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireClientContext();
  const query = await searchParams;
  const view = await withPageErrors(() =>
    portalPayments(ctx, { aba: Array.isArray(query.aba) ? query.aba[0] : query.aba }),
  );
  const { tab } = view;
  const empty = tab === 'notas' ? view.invoices.length === 0 : view.payments.length === 0;

  return (
    <>
      <PageHeader variant="portal" title={T.portalTitle} subtitle={T.portalSubtitle} />
      <nav
        aria-label={T.portalTabsLabel}
        className="mt-5 flex flex-wrap gap-2"
        data-testid="portal-payments-tabs"
      >
        {FINANCE_PORTAL_TABS.map((key) => {
          const active = key === tab;
          return (
            <NextLink
              key={key}
              href={FINANCE_ROUTES.portalList(key)}
              prefetch={false}
              aria-current={active ? 'page' : undefined}
              className={
                active
                  ? 'inline-flex min-h-11 items-center rounded-full bg-slate-950 px-4 text-sm font-semibold text-slate-50 dark:bg-slate-50 dark:text-slate-950'
                  : 'inline-flex min-h-11 items-center rounded-full border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-900'
              }
            >
              {portalTabLabel(FINANCE_PORTAL_TAB_LABELS[key], view.counts[key])}
            </NextLink>
          );
        })}
      </nav>

      {empty ? (
        <Card className="mt-5" data-testid={`portal-payments-empty-${tab}`}>
          <EmptyState title={PORTAL_EMPTY_TITLES[tab]}>{EMPTY_TEXT[tab]}</EmptyState>
        </Card>
      ) : tab === 'notas' ? (
        <ul className="mt-5 space-y-3" data-testid="portal-invoices">
          {view.invoices.map((invoice) => (
            <li
              key={invoice.ulid}
              className="card flex min-w-0 flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
              data-testid="portal-invoice-row"
            >
              <span className="min-w-0">
                <span className="block font-medium [overflow-wrap:anywhere]">
                  {T.invoiceLine(invoice.number, invoice.issuedOnLabel)}
                </span>
                <span className="mt-0.5 block text-sm text-slate-700 tabular-nums dark:text-slate-300">
                  {formatBrl(invoice.amountCents)}
                </span>
              </span>
              {invoice.pdfUrl !== null ? (
                <a
                  href={invoice.pdfUrl}
                  className="btn-secondary min-h-11 shrink-0"
                  data-testid="portal-invoice-pdf"
                >
                  <Download aria-hidden="true" size={16} strokeWidth={1.7} className="shrink-0" />
                  {T.invoiceDownload}
                </a>
              ) : (
                <span className="text-sm text-slate-600 dark:text-slate-400">{T.invoiceNoPdf}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="mt-5 space-y-3" data-testid="portal-payments">
          {view.payments.map((card) => (
            <li key={card.ulid}>
              <PaymentCard card={card} tab={tab} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * Cartão de um título: "Gestão de redes — jan/2027", o valor, o vencimento (ou "Pago em …") e a
 * situação em texto e cor (vencido em REC RED). Em aberto, **Pagar com Pix** leva à página do
 * título (o Pix e o "Já paguei"); pago, **Ver detalhes** e o PDF da nota quando houver.
 */
function PaymentCard({ card, tab }: { card: FinancePortalPaymentCard; tab: FinancePortalTab }) {
  const open = tab === 'aberto';
  const overdue = card.displayStatus === 'overdue' || card.displayStatus === 'overdue_partial';
  const amount = open ? card.balanceCents : card.amountCents;
  return (
    <article
      className="card flex min-w-0 flex-col gap-3 p-4"
      aria-labelledby={`pagamento-${card.ulid}`}
      data-testid="portal-payment-card"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <h2 id={`pagamento-${card.ulid}`} className="min-w-0 font-medium [overflow-wrap:anywhere]">
          {card.description}
        </h2>
        <Badge classes={FINANCE_DISPLAY_STATUS_BADGES[card.displayStatus]} className="shrink-0">
          {card.statusLabel}
        </Badge>
      </div>
      <p className="text-sm [overflow-wrap:anywhere]">
        <span className="font-display text-lg font-semibold tabular-nums">{formatBrl(amount)}</span>
        {open ? (
          <span
            className={
              overdue
                ? ' font-medium text-brand-700 dark:text-brand-300'
                : ' text-slate-700 dark:text-slate-300'
            }
          >
            {' · '}
            {card.dueText}
          </span>
        ) : (
          card.paidOnLabel !== null && (
            <span className="text-slate-700 dark:text-slate-300">
              {' · '}
              {T.paidOn(card.paidOnLabel)}
            </span>
          )
        )}
      </p>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {open ? (
          <LinkButton
            href={FINANCE_ROUTES.portalShow(card.ulid)}
            prefetch={false}
            className="min-h-11"
            data-testid="portal-payment-pay"
          >
            {T.payWithPix}
          </LinkButton>
        ) : (
          <LinkButton
            href={FINANCE_ROUTES.portalShow(card.ulid)}
            prefetch={false}
            variant="secondary"
            className="min-h-11"
            data-testid="portal-payment-details"
          >
            {T.seeDetails}
          </LinkButton>
        )}
        {!open && card.invoicePdfUrl !== null && (
          <a
            href={card.invoicePdfUrl}
            className="btn-secondary min-h-11"
            data-testid="portal-payment-invoice"
          >
            <Download aria-hidden="true" size={16} strokeWidth={1.7} className="shrink-0" />
            {T.invoicePdf}
          </a>
        )}
      </div>
    </article>
  );
}
