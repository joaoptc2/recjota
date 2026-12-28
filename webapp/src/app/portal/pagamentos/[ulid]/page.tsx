import type { Metadata } from 'next';
import { cache } from 'react';
import { avisarQuePagueiNoPortal } from '@/app/_actions/finance-payments';
import { BoletoBlock } from '@/components/finance/boleto-block';
import { ChargeAmount, ChargeFiles } from '@/components/finance/charge-summary';
import { PayerNotice } from '@/components/finance/payer-notice';
import { PixBlock } from '@/components/finance/pix-block';
import { BackLink } from '@/components/layout/back-link';
import { Alert, Badge } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadPortalPayment, portalPaymentTitle } from '@/server/modules/finance/payment-pages';
import { requireClientContext } from '@/server/modules/shell/guards';
import { FinanceFileKind } from '@/shared/enums';
import { PAYMENT_SCREEN_TEXT as T } from '@/shared/finance-payment-screens';
import { FINANCE_DISPLAY_STATUS_BADGES, FINANCE_ROUTES } from '@/shared/finance-view';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';

type Props = { params: Promise<{ ulid: string }> };

const BOLETO_LABEL = FinanceFileKind.label(FinanceFileKind.Boleto);

const load = cache(async (ulid: string) => {
  const ctx = await requireClientContext();
  return loadPortalPayment(ctx, ulid);
});

/** "Cobrança 2026/0123 — {cliente}"; inexistente → o do `not-found.tsx`; de outro cliente → 403. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { ulid } = await params;
  return titleOrHttpInterrupt(() => load(ulid), portalPaymentTitle);
}

/**
 * `/portal/pagamentos/<ulid>` (ESPEC-FASES-2-4, H.2.6; passo F4-12): o título do próprio cliente
 * com o mesmo bloco da página do link — o saldo, **Pagar com Pix** (código, QR, recebedor), o
 * boleto, "Depois de pagar…" e **Já paguei, avisar a RecJota** — quando está em aberto; pago, a data,
 * a nota e os arquivos visíveis. Nunca observação interna nem histórico. Inexistente → 404; de outro
 * cliente, oculto do portal ou cancelado → 403 (a policy nega, como em todo acesso direto por ULID).
 */
export default async function PortalPaymentPage({ params }: Props) {
  const { ulid } = await params;
  const page = await withPageErrors(() => load(ulid));
  const { detail, pix } = page;
  const { card } = detail;
  const overdue = card.displayStatus === 'overdue' || card.displayStatus === 'overdue_partial';
  const paid = card.paidOnLabel !== null;

  return (
    <>
      <BackLink href={FINANCE_ROUTES.portalList()}>{T.portalBack}</BackLink>
      {page.eyebrow !== null && (
        <p className="eyebrow mb-2 [overflow-wrap:anywhere]" data-testid="portal-payment-code">
          {page.eyebrow}
        </p>
      )}
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <h1
          className="min-w-0 font-display text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-3xl"
          data-testid="charge-description"
        >
          {card.description}
        </h1>
        <Badge
          classes={FINANCE_DISPLAY_STATUS_BADGES[card.displayStatus]}
          className="shrink-0"
          data-testid="portal-payment-status"
        >
          {card.statusLabel}
        </Badge>
      </div>
      <p className="mt-1 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
        {[T.competence(detail.competenceLabel), detail.installment]
          .filter((part) => part !== null)
          .join(' · ')}
      </p>

      <ChargeAmount
        label={detail.canPay ? T.balanceLabel : paid ? T.paidLabel : T.balanceLabel}
        amountCents={detail.canPay ? card.balanceCents : card.amountCents}
        dueText={
          detail.canPay ? card.dueText : paid ? T.paidOn(card.paidOnLabel ?? '') : card.dueText
        }
        overdue={detail.canPay && overdue}
      />

      {detail.canPay && (
        <>
          <div className="mt-4 space-y-4">
            {pix !== null ? (
              <PixBlock pix={pix} />
            ) : (
              <div data-testid="pix-unavailable">
                <Alert type="info">{T.pixUnavailable}</Alert>
              </div>
            )}
            {detail.boleto !== null && <BoletoBlock boleto={detail.boleto} />}
          </div>
          <p
            className="mt-5 text-sm text-slate-700 dark:text-slate-300"
            data-testid="charge-confirmation-time"
          >
            {FINANCE_MESSAGES.confirmationTime}
          </p>
          <div className="mt-4">
            <PayerNotice action={avisarQuePagueiNoPortal.bind(null, card.ulid)} />
          </div>
        </>
      )}

      {detail.invoice !== null && (
        <section
          aria-labelledby="nota-titulo"
          className="card mt-6 p-4"
          data-testid="portal-payment-invoice-block"
        >
          <h2 id="nota-titulo" className="text-sm font-semibold">
            {T.invoiceTitle}
          </h2>
          <p className="mt-1 text-sm [overflow-wrap:anywhere]">
            {T.invoiceLine(detail.invoice.number, detail.invoice.issuedOnLabel)}
          </p>
          {detail.invoice.pdfUrl === null && (
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{T.invoiceNoPdf}</p>
          )}
        </section>
      )}

      {/* O boleto sai no bloco dele (em aberto); pago, ele não serve mais — como na página do link. */}
      <ChargeFiles
        files={detail.files.filter((file) => file.kindLabel !== BOLETO_LABEL)}
        invoicePdfUrl={detail.invoice?.pdfUrl ?? null}
      />
    </>
  );
}
