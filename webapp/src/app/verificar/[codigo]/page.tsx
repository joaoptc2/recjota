import type { Metadata } from 'next';
import { cache } from 'react';
import { FileHashCheck } from '@/components/commercial/verify/file-hash-check';
import { PublicShell } from '@/components/public/public-shell';
import { PublicUnavailable } from '@/components/public/public-unavailable';
import { LinkButton } from '@/components/ui';
import { publicPageMetadata } from '@/server/lib/public-page';
import { loadVerifyPage } from '@/server/modules/commercial/contract-public-screens';
import { getShellBranding } from '@/server/modules/shell/queries';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { VERIFY_MESSAGES as V } from '@/shared/rules/commercial/contract-screens';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';

type Params = Promise<{ codigo: string }>;

const load = cache((code: string) => loadVerifyPage(code));

export async function generateMetadata(): Promise<Metadata> {
  const agencyName = (await getShellBranding()).name;
  return publicPageMetadata({ title: V.pageTitle(agencyName) });
}

function HashLine({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-slate-600 dark:text-slate-400">{label}</dt>
      <dd className="font-mono text-xs break-all">{value ?? V.hashUnavailable}</dd>
    </div>
  );
}

/**
 * `/verificar/<código>` (ESPEC-FASES-2-4, G.2.8; passo C11b): o número e a versão do contrato, a
 * situação, as iniciais de quem assinou e os SHA-256; "Confira seu arquivo" calcula o hash do PDF
 * no navegador. Sem enumeração: código malformado e inexistente dão a mesma resposta (200 com
 * "Documento não encontrado"), inclusive percent-encoding inválido (o proxy redireciona com o
 * trecho trocado; C16, C15-04). Limite por IP; Redis fora → tela própria.
 */
export default async function VerifyCodePage({ params }: { params: Params }) {
  const { codigo } = await params;
  // O Next já entrega o parâmetro decodificado; um `decodeURIComponent` a mais derrubava a página
  // (500) com `%` solto. Percent-encoding inválido o proxy já redirecionou para um código
  // inexistente.
  const page = await load(codigo);
  const agencyName = (await getShellBranding()).name;
  const another = (
    <LinkButton href={COMMERCIAL_ROUTES.verify} variant="secondary" className="mt-4 min-h-11">
      {V.another}
    </LinkButton>
  );

  if (page.kind === 'blocked') {
    return (
      <PublicShell agencyName={agencyName} hideContact>
        <PublicUnavailable title={page.title} agencyName={agencyName} testId="verify-blocked">
          <p>{page.message}</p>
        </PublicUnavailable>
      </PublicShell>
    );
  }
  const document = page.document;
  if (document.status === 'not_found') {
    return (
      <PublicShell agencyName={agencyName} hideContact>
        <PublicUnavailable
          title={V.notFoundTitle}
          agencyName={agencyName}
          testId="verify-not-found"
        >
          <p>{COMMERCIAL_MESSAGES.verify.notFound}</p>
        </PublicUnavailable>
        {another}
      </PublicShell>
    );
  }
  return (
    <PublicShell agencyName={agencyName} hideContact eyebrow={`VERIFICAÇÃO · ${document.code}`}>
      <h1
        className="font-display text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-3xl"
        data-testid="verify-result"
      >
        {V.resultTitle(document.number, document.version)}
      </h1>
      <dl className="card mt-4 space-y-3 p-5">
        <div>
          <dt className="text-xs font-medium text-slate-600 dark:text-slate-400">{V.situation}</dt>
          <dd className="font-medium [overflow-wrap:anywhere]">{document.situation}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-slate-600 dark:text-slate-400">{V.signers}</dt>
          <dd>
            {document.signerInitials.length === 0
              ? V.signersNone
              : document.signerInitials.join(', ')}
          </dd>
        </div>
        <HashLine label={V.contentHash} value={document.contentSha256} />
        <HashLine label={V.sentPdfHash} value={document.versionPdfSha256} />
        <HashLine label={V.signedPdfHash} value={document.finalPdfSha256} />
      </dl>
      <div className="mt-6">
        <FileHashCheck
          number={document.number}
          signedPdfSha256={document.signed ? document.finalPdfSha256 : null}
        />
      </div>
      {another}
    </PublicShell>
  );
}
