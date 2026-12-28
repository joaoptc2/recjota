import type { Metadata } from 'next';
import { enviarOrcamento, salvarRascunhoDoOrcamento } from '@/app/_actions/commercial-documents';
import { QuoteEditor } from '@/components/commercial/quote/quote-editor';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Alert, LinkButton } from '@/components/ui';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadQuoteEditorPage } from '@/server/modules/commercial/quote-screens';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { panelNoticeText } from '@/shared/panel-notices';
import { QUOTE_EDITOR_MESSAGES as M } from '@/shared/rules/commercial/agency-screens';

type Params = Promise<{ ulid: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(
    () => loadQuoteEditorPage(ctx, ulid),
    (page) => (page.kind === 'draft' ? M.editTitle(page.numberLabel, page.version) : page.title),
  );
}

/**
 * `/painel/comercial/orcamentos/[ulid]/editar` (ESPEC-FASES-2-4, G.2.2 item 3; passo C10b): o
 * editor do rascunho com totais ao vivo e "Revisar e enviar" na mesma tela. Versão já enviada não
 * muda: a página diz como criar uma versão nova. Outro cliente → 403; inexistente → 404.
 */
export default async function QuoteEditPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Query;
}) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const query = await searchParams;
  const page = await withPageErrors(() => loadQuoteEditorPage(ctx, ulid));
  const back = COMMERCIAL_ROUTES.quote(ulid);

  if (page.kind === 'frozen') {
    return (
      <>
        <BackLink href={back}>Orçamento</BackLink>
        <PageHeader titleOnMobile title={page.title} subtitle={page.numberLabel} />
        <Alert type="info" className="mt-4" live={false}>
          {M.frozenRedirect}
        </Alert>
        <LinkButton href={back} className="mt-4 min-h-11">
          Abrir a página do orçamento
        </LinkButton>
      </>
    );
  }

  return (
    <>
      <BackLink href={back}>Orçamento</BackLink>
      <PageFeedbackProvider initial={panelNoticeText(query.aviso)} consumeUrlNotice>
        <p className="eyebrow mt-2">{M.draftEyebrow(page.version)}</p>
        <PageHeader
          titleOnMobile
          title={M.editTitle(page.numberLabel, page.version)}
          subtitle={page.party.name}
        />
        {page.restoreBlocked !== null && (
          <Alert type="error" className="mt-4" live={false}>
            {page.restoreBlocked}
          </Alert>
        )}
        <div className="mt-6">
          <QuoteEditor
            quoteUlid={page.quoteUlid}
            versionUlid={page.versionUlid}
            lockVersion={page.lockVersion}
            initialState={page.state}
            catalog={page.catalog}
            contratada={page.contratada}
            savedBlockers={page.blockers}
            canSend={page.canSend}
            nextNumber={page.nextNumber}
            previewHtml={page.previewHtml}
            quoteHref={back}
            save={salvarRascunhoDoOrcamento.bind(null, page.quoteUlid)}
            send={enviarOrcamento.bind(null, page.quoteUlid)}
          />
        </div>
      </PageFeedbackProvider>
    </>
  );
}
