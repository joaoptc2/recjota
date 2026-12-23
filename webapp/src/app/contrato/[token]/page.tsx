import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import {
  confirmarAssinaturaDoContrato,
  pedirCodigoDoContrato,
  recusarContrato,
} from '@/app/_actions/contract-link';
import { ContractSigning } from '@/components/commercial/contract/contract-signing';
import { QuoteDocument } from '@/components/commercial/quote/quote-document';
import { PublicShell } from '@/components/public/public-shell';
import { PublicUnavailable } from '@/components/public/public-unavailable';
import { publicPageMetadata } from '@/server/lib/public-page';
import { loadPublicContractPage } from '@/server/modules/commercial/contract-public-screens';
import { agencyDateTimeBr } from '@/shared/commercial-view';
import { CONTRACT_PUBLIC_MESSAGES as M } from '@/shared/rules/commercial/contract-screens';

type Params = Promise<{ token: string }>;

/** Uma leitura por requisição (o limite do GET e a abertura contam uma vez). */
const load = cache((token: string) => loadPublicContractPage(token));

/** Título genérico ("Contrato · {agência}"): é o que a prévia do WhatsApp mostra. `noindex`. */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { token } = await params;
  const page = await load(token);
  if (page.kind === 'not_found') {
    notFound();
  }
  return publicPageMetadata({ title: M.pageTitle(page.agencyName) });
}

/**
 * `/contrato/<token>` — o contrato pelo link pessoal do signatário (ESPEC-FASES-2-4, G.2.6; passo
 * C11b): o documento guardado (conferido pelo hash) com o código e o "Baixar PDF", o que acontece
 * ao assinar, quem assina e o prazo; **Assinar contrato** (CPF + caixas + código por e-mail) e
 * "Não vou assinar". Assinado, recusado, corrigido, cancelado, vencido ou aguardando a RecJota →
 * 200 com o que aconteceu e o que fazer. Limite estourado, Redis fora ou documento que não confere
 * → tela própria. Token inexistente → 404. O token nunca volta no retorno das ações.
 */
export default async function PublicContractPage({ params }: { params: Params }) {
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
    return (
      <PublicShell
        agencyName={page.agencyName}
        contactMessage={contact}
        hideContact
        eyebrow={page.number === null ? undefined : `CONTRATO ${page.number}`}
      >
        <PublicUnavailable
          title={page.title}
          agencyName={page.agencyName}
          contactMessage={contact}
          testId={`contract-state-${page.state}`}
        >
          <p>{page.message}</p>
          {page.finalHref !== null && (
            <a
              href={page.finalHref}
              className="btn-secondary mt-4 min-h-11"
              rel="noopener"
              data-testid="contract-final-pdf"
            >
              {M.finalPdf}
            </a>
          )}
        </PublicUnavailable>
      </PublicShell>
    );
  }

  const { view } = page;
  const deadline =
    view.deadlineAt === null ? null : agencyDateTimeBr(new Date(view.deadlineAt)).date;
  return (
    <PublicShell
      agencyName={page.agencyName}
      contactMessage={contact}
      eyebrow={`CONTRATO ${view.number} · v${view.version}`}
    >
      <h1 className="font-display text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-3xl">
        {view.title}
      </h1>
      <div className="mt-3 space-y-1 text-sm text-slate-700 dark:text-slate-200">
        <p className="font-mono text-xs [overflow-wrap:anywhere]">
          {M.documentCode(view.documentCode)}
        </p>
        {view.agencySeal !== null && <p className="[overflow-wrap:anywhere]">{view.agencySeal}</p>}
        {deadline !== null && <p>{M.deadline(deadline)}</p>}
      </div>
      <div className="mt-3">
        {view.pdfReady ? (
          <a
            href={page.pdfHref}
            className="btn-secondary min-h-11"
            rel="noopener"
            data-testid="contract-pdf"
          >
            {M.pdf}
          </a>
        ) : (
          <p className="text-sm">{M.pdfPreparing}</p>
        )}
      </div>
      <QuoteDocument html={view.documentHtml} label={M.documentTitle(view.number)} />
      <section aria-labelledby="contrato-o-que-acontece" className="card mt-6 space-y-2 p-5">
        <h2 id="contrato-o-que-acontece" className="text-base font-semibold">
          {M.whatHappensTitle}
        </h2>
        <p className="text-sm text-slate-700 dark:text-slate-200">{view.whatHappens}</p>
      </section>
      <section className="sticky bottom-0 z-10 -mx-4 mt-6 border-t border-slate-200 bg-paper/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur dark:border-slate-800 dark:bg-slate-950/95">
        <ContractSigning
          contentSha256={view.contentSha256}
          consentTexts={view.consentTexts}
          signerLine={M.signerLine(view.signer.name, view.signer.maskedEmail)}
          requestCode={pedirCodigoDoContrato.bind(null, token)}
          confirm={confirmarAssinaturaDoContrato.bind(null, token)}
          decline={recusarContrato.bind(null, token)}
        />
      </section>
    </PublicShell>
  );
}
