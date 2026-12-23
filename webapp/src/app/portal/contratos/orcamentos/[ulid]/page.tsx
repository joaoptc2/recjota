import type { Metadata } from 'next';
import { cache } from 'react';
import { confirmarAceiteNoPortal, pedirCodigoNoPortal } from '@/app/_actions/portal-commercial';
import { PortalQuoteAccept } from '@/components/commercial/quote/portal-quote-accept';
import { QuoteDocument } from '@/components/commercial/quote/quote-document';
import { QuoteSummary } from '@/components/commercial/quote/quote-summary';
import { BackLink } from '@/components/layout/back-link';
import { Alert, Badge } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadPortalQuotePage, portalQuoteTitle } from '@/server/modules/commercial/queries/portal';
import { requireClientContext } from '@/server/modules/shell/guards';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { QUOTE_FLOW_MESSAGES } from '@/shared/rules/commercial/quote-flow';
import { QUOTE_SCREEN_MESSAGES as M } from '@/shared/rules/commercial/quote-screens';

type Props = { params: Promise<{ ulid: string }> };

const load = cache(async (ulid: string) => {
  const ctx = await requireClientContext();
  return loadPortalQuotePage(ctx, ulid);
});

/** "Orçamento 2026/113 — {cliente}"; inexistente → o do `not-found.tsx`; rascunho ou de outro cliente → 403. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { ulid } = await params;
  return titleOrHttpInterrupt(() => load(ulid), portalQuoteTitle);
}

/**
 * `/portal/contratos/orcamentos/<ulid>` (ESPEC-FASES-2-4, G.2.7; passo C11a): o mesmo documento da
 * página pública (conferido pelo hash), com o resumo, a situação e, com o orçamento aberto, o
 * **Aceitar orçamento** com o código no e-mail da conta. Aceito: quem aceitou, quando e por onde
 * (sem IP nem hash), com o comprovante. Inexistente → 404; rascunho ou de outro cliente → 403 (a
 * policy nega, como em todo acesso direto por ULID).
 */
export default async function PortalQuotePage({ params }: Props) {
  const { ulid } = await params;
  const page = await withPageErrors(() => load(ulid));
  const { detail } = page;
  const canAccept =
    detail.canAccept && detail.consentTexts !== null && detail.contentSha256 !== null;

  return (
    <>
      <BackLink href={COMMERCIAL_ROUTES.portal()}>{M.portalBack}</BackLink>
      <div className="mb-3">
        <Badge data-testid="portal-quote-status">{page.statusLabel}</Badge>
      </div>
      <QuoteSummary
        eyebrow={page.eyebrow}
        title={detail.title}
        totalOnceCents={detail.totalOnceCents}
        totalMonthlyCents={detail.totalMonthlyCents}
        monthlyDueDay={detail.monthlyDueDay}
        plan={detail.plan}
        documentCode={detail.documentCode}
        pdf={{ href: page.pdfHref, ready: detail.pdfReady }}
      />
      {page.acceptedLine !== null && (
        <div className="card mt-4 space-y-3 p-4" data-testid="portal-quote-accepted">
          <p className="text-sm [overflow-wrap:anywhere]">{page.acceptedLine}</p>
          {page.receiptHref !== null &&
            (detail.acceptance?.receiptReady ? (
              <a href={page.receiptHref} className="btn-secondary min-h-11" rel="noopener">
                {M.receipt}
              </a>
            ) : (
              <p className="text-sm text-slate-700 dark:text-slate-300">{M.receiptPreparing}</p>
            ))}
        </div>
      )}
      {canAccept && detail.consentTexts !== null && detail.contentSha256 !== null && (
        <div className="mt-4">
          <PortalQuoteAccept
            accept={{
              mode: 'portal',
              contratante: detail.contratante,
              contentSha256: detail.contentSha256,
              consentTexts: detail.consentTexts,
              prefill: { name: '', email: '' },
              accountEmail: detail.maskedAccountEmail,
              requestCode: pedirCodigoNoPortal.bind(null, detail.quoteUlid),
              confirm: confirmarAceiteNoPortal.bind(null, detail.quoteUlid),
              receiptHref: COMMERCIAL_ROUTES.portalQuoteReceipt(detail.quoteUlid),
              pdfHref: page.pdfHref,
            }}
          />
        </div>
      )}
      {page.documentHtml !== null ? (
        <QuoteDocument html={page.documentHtml} label={M.documentTitle(detail.number)} />
      ) : (
        <Alert type="error" className="mt-6" data-testid="portal-quote-integrity">
          {QUOTE_FLOW_MESSAGES.integrityBroken}
        </Alert>
      )}
    </>
  );
}
