import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import {
  confirmarAceiteDoOrcamento,
  pedirAjusteDoOrcamento,
  pedirCodigoDoOrcamento,
  pedirVersaoAtualizada,
  recusarOrcamento,
} from '@/app/_actions/quote-link';
import { PublicQuoteResponse } from '@/components/commercial/quote/public-quote-response';
import { PublicRenewalForm } from '@/components/commercial/quote/public-renewal-form';
import { QuoteDocument } from '@/components/commercial/quote/quote-document';
import { QuoteSummary } from '@/components/commercial/quote/quote-summary';
import { PublicShell } from '@/components/public/public-shell';
import { PublicUnavailable } from '@/components/public/public-unavailable';
import { publicPageMetadata } from '@/server/lib/public-page';
import { loadPublicQuotePage } from '@/server/modules/commercial/public-quote-page';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { QUOTE_SCREEN_MESSAGES as M } from '@/shared/rules/commercial/quote-screens';

type Params = Promise<{ token: string }>;

/** Uma leitura por requisição (o limite do GET e a abertura contam uma vez). */
const load = cache((token: string) => loadPublicQuotePage(token));

/**
 * Título genérico ("Orçamento · {agência}"), sem número, nome nem valor: é o que a prévia do
 * WhatsApp mostra. `noindex` e `no-referrer` (também nos cabeçalhos do proxy, A.4). Token
 * inexistente: o `notFound()` sai daqui, para o Next usar o título do `not-found.tsx`.
 */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { token } = await params;
  const page = await load(token);
  if (page.kind === 'not_found') {
    notFound();
  }
  return publicPageMetadata({ title: M.pageTitle(page.agencyName) });
}

/**
 * `/orcamento/<token>` — o orçamento pelo link pessoal, sem conta (ESPEC-FASES-2-4, G.2.5; passo
 * C11a): o cabeçalho em mono ("ORÇAMENTO 2026/113 · v2 · 24 DEZ 2026 · VÁLIDO ATÉ 08 JAN 2027"),
 * título, Total, plano, o documento guardado (conferido pelo hash) com o código e o "Baixar PDF", e
 * o rodapé fixo com **Aceitar orçamento**, "Pedir ajuste" e "Não vou seguir". Revogado, substituído,
 * vencido, cancelado, recusado ou aceito → 200 com o que aconteceu e o que fazer (aceito: o
 * comprovante; vencido ou substituído: "Pedir versão atualizada"). Limite estourado ou Redis fora
 * → tela própria. Token inexistente ou de cliente excluído → 404 (`/orcamento/not-found.tsx`). As
 * ações ficam ligadas ao token por `.bind`; o token nunca volta no retorno.
 */
export default async function PublicQuotePage({ params }: { params: Params }) {
  const { token } = await params;
  const page = await load(token);
  if (page.kind === 'not_found') {
    notFound();
  }
  const contact = M.contactMessage;

  if (page.kind === 'blocked') {
    return (
      <PublicShell agencyName={page.agencyName} contactMessage={contact} hideContact>
        <PublicUnavailable
          title={page.title}
          agencyName={page.agencyName}
          contactMessage={contact}
          testId={page.testId}
        >
          <p>{page.message}</p>
        </PublicUnavailable>
      </PublicShell>
    );
  }

  if (page.kind === 'state') {
    const { result } = page;
    return (
      <PublicShell
        agencyName={page.agencyName}
        contactMessage={contact}
        hideContact
        eyebrow={
          'number' in result && result.number !== null ? `ORÇAMENTO ${result.number}` : undefined
        }
      >
        <PublicUnavailable
          title={page.title}
          agencyName={page.agencyName}
          contactMessage={contact}
          testId={`quote-state-${result.state}`}
        >
          <p>{result.message}</p>
          {page.accepted !== null && (
            <div className="mt-4 space-y-3">
              <p className="text-sm">{page.accepted.acceptedLine}</p>
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                {page.accepted.receiptReady ? (
                  <a
                    href={page.accepted.receiptHref}
                    className="btn-secondary min-h-11"
                    data-testid="quote-receipt"
                    rel="noopener"
                  >
                    {M.receipt}
                  </a>
                ) : (
                  <p className="text-sm" data-testid="quote-receipt-preparing">
                    {M.receiptPreparing}
                  </p>
                )}
                <a href={page.accepted.pdfHref} className="btn-secondary min-h-11" rel="noopener">
                  {M.pdf}
                </a>
              </div>
            </div>
          )}
        </PublicUnavailable>
        {page.renewal !== null && (
          <section className="card mt-4 p-5" data-testid="quote-renewal">
            <PublicRenewalForm
              title={page.renewal.label}
              action={pedirVersaoAtualizada.bind(null, token)}
            />
          </section>
        )}
      </PublicShell>
    );
  }

  const { view } = page;
  return (
    <PublicShell agencyName={page.agencyName} contactMessage={contact} eyebrow={page.eyebrow}>
      <QuoteSummary
        title={view.title}
        totalOnceCents={view.totalOnceCents}
        totalMonthlyCents={view.totalMonthlyCents}
        monthlyDueDay={view.monthlyDueDay}
        plan={view.plan}
        documentCode={view.documentCode}
        pdf={{ href: page.pdfHref, ready: view.pdfReady }}
      />
      <QuoteDocument html={view.documentHtml} label={M.documentTitle(view.number)} />
      <PublicQuoteResponse
        accept={{
          mode: 'link',
          contratante: view.contratante,
          contentSha256: view.contentSha256,
          consentTexts: view.consentTexts,
          prefill: { name: view.recipient.name ?? '', email: view.recipient.email ?? '' },
          accountEmail: null,
          requestCode: pedirCodigoDoOrcamento.bind(null, token),
          confirm: confirmarAceiteDoOrcamento.bind(null, token),
          receiptHref: COMMERCIAL_ROUTES.publicQuoteReceipt(token),
          pdfHref: page.pdfHref,
        }}
        decline={recusarOrcamento.bind(null, token)}
        requestChange={pedirAjusteDoOrcamento.bind(null, token)}
      />
    </PublicShell>
  );
}
