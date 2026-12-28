import type { Metadata } from 'next';
import {
  confirmarAssinaturaNoPortal,
  pedirCodigoDoContratoNoPortal,
} from '@/app/_actions/portal-commercial';
import { ContractSigning } from '@/components/commercial/contract/contract-signing';
import { QuoteDocument } from '@/components/commercial/quote/quote-document';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Alert, Badge, Card, NEUTRAL_BADGE } from '@/components/ui';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadPortalContractPage } from '@/server/modules/commercial/contract-public-screens';
import { requireClientContext } from '@/server/modules/shell/guards';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { CONTRACT_FLOW_MESSAGES } from '@/shared/rules/commercial/contract-flow';
import {
  PORTAL_CONTRACT_MESSAGES as M,
  CONTRACT_PUBLIC_MESSAGES as P,
} from '@/shared/rules/commercial/contract-screens';

type Params = Promise<{ ulid: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await requireClientContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(
    () => loadPortalContractPage(ctx, ulid),
    (page) => `Contrato ${page.detail.number}`,
  );
}

/**
 * `/portal/contratos/[ulid]` (ESPEC-FASES-2-4, G.2.7; passo C11b): o contrato para o
 * client_admin — situação, assinaturas por iniciais, o documento, o PDF e, quando a assinatura é
 * dele (o e-mail da conta é o do signatário), **Assinar contrato** com o código no e-mail da
 * conta. Nada técnico. Outro cliente ou rascunho → 403 pela policy.
 */
export default async function PortalContractPage({ params }: { params: Params }) {
  const ctx = await requireClientContext();
  const { ulid } = await params;
  const page = await withPageErrors(() => loadPortalContractPage(ctx, ulid));
  const { detail } = page;

  return (
    <>
      <BackLink href={COMMERCIAL_ROUTES.portal('contratos')}>{M.back}</BackLink>
      <p className="eyebrow mt-2">{`CONTRATO ${detail.number} · v${detail.version}`}</p>
      <PageHeader variant="portal" title={detail.title} />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Badge classes={NEUTRAL_BADGE} data-testid="portal-contract-status">
          {page.statusLabel}
        </Badge>
        {page.completedLine !== null && <span className="text-sm">{page.completedLine}</span>}
      </div>
      <Card className="mt-4 p-4">
        <h2 className="text-base font-semibold">{M.signersTitle}</h2>
        <ul className="mt-2 space-y-1 text-sm">
          {detail.signers.map((signer) => (
            <li key={`${signer.party}-${signer.initials}`}>
              {`${M.signerParty[signer.party]} · ${signer.initials} · ${signer.status === 'signed' ? 'assinou' : 'ainda não assinou'}`}
            </li>
          ))}
        </ul>
      </Card>
      {detail.documentCode !== null && (
        <p className="mt-3 font-mono text-xs [overflow-wrap:anywhere]">
          {P.documentCode(detail.documentCode)}
        </p>
      )}
      <div className="mt-3">
        {detail.finalReady || detail.pdfReady ? (
          <a
            href={page.pdfHref}
            className="btn-secondary min-h-11"
            rel="noopener"
            data-testid="portal-contract-pdf"
          >
            {detail.finalReady ? P.finalPdf : P.pdf}
          </a>
        ) : (
          <p className="text-sm">{P.pdfPreparing}</p>
        )}
      </div>
      {detail.signerIsOther !== null && (
        <Alert type="info" className="mt-4" live={false}>
          {detail.signerIsOther}
        </Alert>
      )}
      {page.documentHtml !== null ? (
        <QuoteDocument html={page.documentHtml} label={P.documentTitle(detail.number)} />
      ) : (
        // O documento guardado não confere com o hash do envio (C16, C15-05): sem HTML e sem assinar.
        <Alert type="error" className="mt-6" data-testid="portal-contract-integrity">
          {CONTRACT_FLOW_MESSAGES.integrityBroken}
        </Alert>
      )}
      {detail.canSign && detail.contentSha256 !== null && detail.consentTexts !== null && (
        <Card className="mt-6 p-4" data-testid="portal-contract-sign">
          <ContractSigning
            contentSha256={detail.contentSha256}
            consentTexts={detail.consentTexts}
            signerLine={M.accountEmail(detail.maskedAccountEmail ?? '')}
            requestCode={pedirCodigoDoContratoNoPortal.bind(null, detail.contractUlid)}
            confirm={confirmarAssinaturaNoPortal.bind(null, detail.contractUlid)}
          />
        </Card>
      )}
    </>
  );
}
