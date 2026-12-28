import { MessageCircle } from 'lucide-react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { avisarQuePagueiPeloLink } from '@/app/_actions/finance-payments';
import { BoletoBlock } from '@/components/finance/boleto-block';
import { ChargeAmount, ChargeFiles, isOverdueText } from '@/components/finance/charge-summary';
import { PayerNotice } from '@/components/finance/payer-notice';
import { PixBlock } from '@/components/finance/pix-block';
import { PublicShell, publicContactHref } from '@/components/public/public-shell';
import { PublicUnavailable } from '@/components/public/public-unavailable';
import { Alert } from '@/components/ui/display';
import { publicPageMetadata } from '@/server/lib/public-page';
import { loadPublicChargePage } from '@/server/modules/finance/payment-pages';
import { PAYMENT_SCREEN_TEXT as T } from '@/shared/finance-payment-screens';
import { FINANCE_PUBLIC_PAGE_TITLE } from '@/shared/finance-view';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';

type Params = Promise<{ token: string }>;

/** Uma leitura por requisição (o limite da página e a abertura contam uma vez). */
const load = cache((token: string) => loadPublicChargePage(token));

/**
 * Título fixo "Cobrança — RecJota", sem valor, nome nem código: é o que a prévia do WhatsApp
 * mostra (H.2.5 e H.9). `noindex` e `no-referrer` (também nos cabeçalhos do proxy, A.4). Token
 * inexistente: o `notFound()` sai daqui, para o Next usar o título do `not-found.tsx`.
 */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { token } = await params;
  const page = await load(token);
  if (page.kind === 'not_found') {
    notFound();
  }
  return publicPageMetadata({ title: FINANCE_PUBLIC_PAGE_TITLE });
}

/**
 * `/pagar/<token>` — a cobrança pelo link, sem conta (ESPEC-FASES-2-4, H.2.5; passo F4-12):
 * "COBRANÇA 2026/0123", descrição, cliente, o saldo em destaque com o vencimento, **Pagar com
 * Pix** (código, **Copiar código Pix**, QR, recebedor), o boleto quando houver, "Depois de pagar…",
 * **Já paguei, avisar a RecJota** e **Falar no WhatsApp**. Pago, cancelado, link sem validade →
 * 200 com o que aconteceu e o que fazer (pago: a nota e os arquivos visíveis). Limite estourado ou
 * serviço interno fora → tela própria. Token inexistente ou de cliente excluído → 404
 * (`/pagar/not-found.tsx`). A ação fica ligada ao token por `.bind`; o token nunca volta no retorno
 * e a página nunca mostra observação interna, outro título nem dado técnico.
 */
export default async function PublicChargePage({ params }: { params: Params }) {
  const { token } = await params;
  const page = await load(token);
  if (page.kind === 'not_found') {
    notFound();
  }

  if (page.kind === 'blocked') {
    return (
      <PublicShell agencyName={page.agencyName} hideContact>
        <PublicUnavailable
          title={page.title}
          agencyName={page.agencyName}
          contactMessage={T.contactMessage}
          testId={page.testId}
        >
          <p>{page.message}</p>
        </PublicUnavailable>
      </PublicShell>
    );
  }

  if (page.kind === 'state') {
    const paid = page.page;
    return (
      <PublicShell agencyName={page.agencyName} hideContact eyebrow={page.eyebrow ?? undefined}>
        <PublicUnavailable
          title={page.title}
          agencyName={page.agencyName}
          contactMessage={page.contactMessage}
          testId={`charge-state-${page.state}`}
        >
          {paid !== null && (
            <p className="font-medium text-slate-900 [overflow-wrap:anywhere] dark:text-slate-100">
              {paid.description}
            </p>
          )}
          <p className={paid !== null ? 'mt-1' : undefined}>{page.message}</p>
        </PublicUnavailable>
        {paid !== null && <ChargeFiles files={paid.files} invoicePdfUrl={paid.invoicePdfUrl} />}
      </PublicShell>
    );
  }

  const charge = page.page;
  return (
    <PublicShell agencyName={page.agencyName} eyebrow={page.eyebrow} hideContact>
      <h1
        className="font-display text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-3xl"
        data-testid="charge-description"
      >
        {charge.description}
      </h1>
      <p className="mt-1 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
        {T.clientLine(charge.clientDisplayName)}
      </p>

      <ChargeAmount
        label={T.balanceLabel}
        amountCents={charge.balanceCents}
        dueText={charge.dueText}
        overdue={isOverdueText(charge.dueText)}
      />

      <div className="mt-4 space-y-4">
        {charge.pix !== null ? (
          <PixBlock pix={charge.pix} />
        ) : (
          <div data-testid="pix-unavailable">
            <Alert type="info">{T.pixUnavailable}</Alert>
          </div>
        )}
        {charge.boleto !== null && <BoletoBlock boleto={charge.boleto} />}
      </div>

      <p
        className="mt-5 text-sm text-slate-700 dark:text-slate-300"
        data-testid="charge-confirmation-time"
      >
        {FINANCE_MESSAGES.confirmationTime}
      </p>

      <div className="mt-4">
        <PayerNotice action={avisarQuePagueiPeloLink.bind(null, token)} />
      </div>
      <div className="mt-3">
        <a
          href={charge.whatsAppUrl ?? publicContactHref(T.contactMessage)}
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
          className="btn-secondary min-h-11 w-full sm:w-auto"
          data-testid="charge-whatsapp"
        >
          <MessageCircle aria-hidden="true" size={18} strokeWidth={1.7} className="shrink-0" />
          {T.talkOnWhatsApp}
          <span className="sr-only"> {T.newTab}</span>
        </a>
      </div>

      <ChargeFiles files={charge.files} invoicePdfUrl={charge.invoicePdfUrl} />
    </PublicShell>
  );
}
