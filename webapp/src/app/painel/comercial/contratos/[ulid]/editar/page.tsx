import type { Metadata } from 'next';
import {
  enviarContratoParaAssinatura,
  salvarRascunhoDoContrato,
} from '@/app/_actions/commercial-documents';
import { ContractEditor } from '@/components/commercial/contract/contract-editor';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Alert, LinkButton } from '@/components/ui';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import {
  contractPageTitle,
  loadContractEditorPage,
} from '@/server/modules/commercial/contract-screens';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { panelNoticeText } from '@/shared/panel-notices';
import { CONTRACT_SCREEN_MESSAGES as M } from '@/shared/rules/commercial/agency-screens';

type Params = Promise<{ ulid: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(() => loadContractEditorPage(ctx, ulid), contractPageTitle);
}

/**
 * `/painel/comercial/contratos/[ulid]/editar` (ESPEC-FASES-2-4, G.2.4; passo C10b): o editor do
 * rascunho do contrato (campos por seção, avisos legais, quem assina) e "Enviar para assinatura".
 * Versão enviada não muda aqui (a página leva ao contrato). Outro cliente → 403.
 */
export default async function ContractEditPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Query;
}) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const query = await searchParams;
  const page = await withPageErrors(() => loadContractEditorPage(ctx, ulid));
  const back = COMMERCIAL_ROUTES.contract(ulid);

  if (page.kind === 'frozen') {
    return (
      <>
        <BackLink href={back}>Contrato</BackLink>
        <PageHeader titleOnMobile title={page.label} />
        <Alert type="info" className="mt-4" live={false}>
          Esta versão já foi enviada e não muda mais. Para mudar, toque em "Corrigir contrato" na
          página do contrato.
        </Alert>
        <LinkButton href={back} className="mt-4 min-h-11">
          Abrir o contrato
        </LinkButton>
      </>
    );
  }

  return (
    <>
      <BackLink href={page.quote.href}>{`Orçamento ${page.quote.number}`}</BackLink>
      <PageFeedbackProvider initial={panelNoticeText(query.aviso)} consumeUrlNotice>
        <PageHeader
          titleOnMobile
          title={M.editTitle(page.label, page.version)}
          subtitle={[page.title, page.clientName].filter(Boolean).join(' · ')}
        />
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          {M.quoteLine(page.quote.number, page.quote.version)} ·{' '}
          {M.totalsLine(page.totals.totalOnceCents, page.totals.totalMonthlyCents)}
        </p>
        {page.restoreBlocked !== null && (
          <Alert type="error" className="mt-4" live={false}>
            {page.restoreBlocked}
          </Alert>
        )}
        <div className="mt-6">
          <ContractEditor
            contractUlid={page.contractUlid}
            versionUlid={page.versionUlid}
            lockVersion={page.lockVersion}
            contratanteKind={page.contratanteKind}
            terms={page.terms}
            specialConditions={page.specialConditions}
            signer={page.signer}
            plan={page.plan}
            hasPricedLicenseItem={page.hasPricedLicenseItem}
            adjustments={page.adjustments}
            warnings={page.warnings}
            blockers={page.blockers}
            agencySigner={page.agencySigner}
            canUncheckConsumer={page.canUncheckConsumer}
            canSend={page.canSend}
            save={salvarRascunhoDoContrato.bind(null, page.contractUlid)}
            send={enviarContratoParaAssinatura.bind(null, page.contractUlid)}
          />
        </div>
      </PageFeedbackProvider>
    </>
  );
}
