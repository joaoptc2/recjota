import type { Metadata } from 'next';
import NextLink from 'next/link';
import {
  cancelarOrcamento,
  criarNovaVersao,
  descartarRascunho,
  gerarContrato,
  gerarPdfDoOrcamentoDeNovo,
  reenviarLinkDoOrcamento,
  registrarAceiteInformado,
  revogarLinkDoOrcamento,
} from '@/app/_actions/commercial-documents';
import { IssueLinkButton } from '@/components/commercial/issue-link-button';
import { ReportedAcceptanceForm } from '@/components/commercial/quote/reported-acceptance-form';
import { ActionButton, PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { ActionFormDialog } from '@/components/galleries/admin/action-form-dialog';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Alert, Badge, Card, Checkbox, LinkButton, NEUTRAL_BADGE } from '@/components/ui';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadQuoteDetailPage, quotePageTitle } from '@/server/modules/commercial/quote-screens';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import {
  COMMERCIAL_ROUTES,
  CONTRACT_STATUS_BADGES,
  QUOTE_STATUS_BADGES,
} from '@/shared/commercial-view';
import { ContractStatus } from '@/shared/enums/contract-status';
import { QuoteStatus } from '@/shared/enums/quote-status';
import { panelNoticeText } from '@/shared/panel-notices';
import { QUOTE_DETAIL_MESSAGES as M } from '@/shared/rules/commercial/agency-screens';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { formatBrl } from '@/shared/rules/money';

type Params = Promise<{ ulid: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(() => loadQuoteDetailPage(ctx, ulid), quotePageTitle);
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="min-w-0" data-testid={id}>
      <h2 id={id} className="mb-3 text-base font-semibold text-slate-900 dark:text-slate-100">
        {title}
      </h2>
      {children}
    </section>
  );
}

function money(once: number, monthly: number): string {
  return monthly > 0 ? `${formatBrl(once)} + ${formatBrl(monthly)}/mês` : formatBrl(once);
}

const LINK_STATE = {
  active: M.linkActive,
  revoked: M.linkRevoked,
  expired: M.linkExpired,
} as const;

/**
 * `/painel/comercial/orcamentos/[ulid]` (ESPEC-FASES-2-4, G.2.2 item 4 e G.6; passo C10b): a
 * situação, as versões com o PDF, os links de aceite (reenviar com WhatsApp e cópia, revogar), o
 * aceite (pelo link, pelo portal ou informado, com comprovante), o contrato, a trilha com "Trilha
 * íntegra" e as ações (continuar editando, descartar rascunho, criar nova versão, cancelar,
 * registrar aceite informado, gerar contrato). Outro cliente → 403; inexistente → 404.
 */
export default async function QuoteDetailPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Query;
}) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const query = await searchParams;
  const page = await withPageErrors(() => loadQuoteDetailPage(ctx, ulid));
  const live = page.liveVersion;

  return (
    <>
      <BackLink href={COMMERCIAL_ROUTES.hub()}>{M.back}</BackLink>
      <PageFeedbackProvider initial={panelNoticeText(query.aviso)} consumeUrlNotice>
        <div className="flex min-w-0 flex-col gap-3">
          <PageHeader titleOnMobile title={page.title} subtitle={page.numberLabel} />
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            <Badge classes={QUOTE_STATUS_BADGES[page.status]} data-testid="quote-status">
              {QuoteStatus.label(page.status)}
            </Badge>
            {/* Nome longo sem espaço (até 120 caracteres) quebra aqui, sem rolagem lateral (C13). */}
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {page.party.kind === 'client' ? M.partyClient : M.partyLead}:{' '}
              {page.party.href === null ? (
                page.party.name
              ) : (
                <NextLink href={page.party.href} className="underline underline-offset-2">
                  {page.party.name}
                </NextLink>
              )}
            </span>
            {page.ownerName !== null && <span>{M.owner(page.ownerName)}</span>}
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300" data-testid="quote-sent-line">
            {page.sentLine ?? M.draftLine}
          </p>
        </div>

        {page.restoreBlocked !== null && (
          <Alert type="error" className="mt-4" live={false}>
            {page.restoreBlocked}
          </Alert>
        )}
        {page.needsClient !== null && (
          <Alert type="info" className="mt-4" live={false} data-testid="quote-needs-client">
            <p>{page.needsClient.message}</p>
            {page.needsClient.leadHref !== null && (
              <NextLink href={page.needsClient.leadHref} className="mt-1 inline-block underline">
                {M.openLead}
              </NextLink>
            )}
          </Alert>
        )}

        <div className="mt-6 grid min-w-0 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-6">
            <Card className="p-4">
              <p className="eyebrow">{M.totals}</p>
              <p className="mt-1 font-display text-2xl font-semibold tracking-tight">
                {money(page.totals.totalOnceCents, page.totals.totalMonthlyCents)}
              </p>
            </Card>

            <Section id="quote-actions" title={M.actionsTitle}>
              <div className="flex flex-wrap gap-2">
                {page.draft !== null && page.can.edit && (
                  <LinkButton
                    href={COMMERCIAL_ROUTES.quoteEdit(page.quoteUlid)}
                    className="min-h-11"
                  >
                    {M.continueEditing}
                  </LinkButton>
                )}
                {page.can.revise && (
                  <ActionButton
                    action={criarNovaVersao.bind(null, page.quoteUlid)}
                    pendingLabel="Abrindo…"
                    className="min-h-11 px-3 text-sm"
                  >
                    {M.revise}
                  </ActionButton>
                )}
                {page.can.createContract && (
                  <ActionButton
                    action={gerarContrato.bind(null, page.quoteUlid)}
                    pendingLabel={M.creatingContract}
                    variant="primary"
                    className="min-h-11 px-3 text-sm"
                  >
                    {M.createContract}
                  </ActionButton>
                )}
                {page.can.registerReported && live !== null && (
                  <ReportedAcceptanceForm
                    uploadUrl={COMMERCIAL_ROUTES.acceptanceUpload(page.quoteUlid)}
                    register={registrarAceiteInformado.bind(null, page.quoteUlid, live.ulid)}
                  />
                )}
                {page.draft !== null && page.can.discard && (
                  <ActionButton
                    action={descartarRascunho.bind(null, page.draft.ulid, page.draft.lockVersion)}
                    confirm={M.discardDraftConfirm(page.draft.version)}
                    confirmLabel={M.discardDraft}
                    pendingLabel="Descartando…"
                    className="min-h-11 px-3 text-sm"
                  >
                    {M.discardDraft}
                  </ActionButton>
                )}
                {page.can.cancel && (
                  <ActionFormDialog
                    triggerLabel={M.cancel}
                    triggerClassName="min-h-11 px-3 text-sm"
                    title={M.cancel}
                    description={M.cancelIntro}
                    action={cancelarOrcamento.bind(null, page.quoteUlid, page.status)}
                    idPrefix="cancelar-orcamento"
                    fields={[
                      { name: 'reason', label: M.cancelReason, kind: 'textarea', maxLength: 500 },
                    ]}
                    submitLabel={M.cancel}
                    submitVariant="danger"
                    pendingLabel="Cancelando…"
                    testId="quote-cancel-form"
                  >
                    <Checkbox
                      id="cancelar-orcamento-avisar"
                      name="notifyRecipients"
                      label={M.cancelNotify}
                      className="min-h-11"
                    />
                  </ActionFormDialog>
                )}
              </div>
            </Section>

            <Section id="quote-versions" title={M.versionsTitle}>
              <ul className="space-y-2">
                {page.versions.map((version) => (
                  <li
                    key={version.ulid}
                    className="card flex min-w-0 flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="font-medium">
                        {M.versionLine(version.version, version.statusLabel)}
                      </p>
                      <p className="text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                        {[version.sentOn, money(version.totalOnceCents, version.totalMonthlyCents)]
                          .filter((part) => part !== null)
                          .join(' · ')}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {version.pdfHref !== null ? (
                        <a
                          href={version.pdfHref}
                          className="btn-secondary min-h-11 px-3 text-sm"
                          rel="noopener"
                        >
                          {M.versionPdf}
                        </a>
                      ) : version.pdfStatus !== null ? (
                        <p className="text-sm text-slate-600 dark:text-slate-300">
                          {M.versionPdfPreparing}
                        </p>
                      ) : null}
                      {page.can.regeneratePdf && version.pdfStatus === 'failed' && (
                        <ActionButton
                          action={gerarPdfDoOrcamentoDeNovo.bind(
                            null,
                            page.quoteUlid,
                            version.version,
                          )}
                          pendingLabel="Pedindo…"
                          className="min-h-11 px-3 text-sm"
                        >
                          {M.versionPdfRetry}
                        </ActionButton>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </Section>

            <Section id="quote-links" title={M.linksTitle}>
              {page.links.length === 0 ? (
                <p className="text-sm text-slate-600 dark:text-slate-300">{M.linksEmpty}</p>
              ) : (
                <ul className="space-y-2">
                  {page.links.map((link) => (
                    <li
                      key={link.ulid}
                      className="card min-w-0 space-y-2 p-4"
                      data-testid="quote-link-row"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium [overflow-wrap:anywhere]">
                          {link.recipientName}
                        </span>
                        <Badge classes={NEUTRAL_BADGE}>{LINK_STATE[link.state]}</Badge>
                        <span className="text-xs text-slate-600 dark:text-slate-400">
                          v{link.version}
                        </span>
                      </div>
                      <p className="text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                        {link.recipientEmail} · {M.linkOpens(link.opens, link.lastOpened)}
                      </p>
                      {page.can.manageLinks && link.state !== 'revoked' && (
                        <div className="flex flex-wrap items-start gap-2">
                          <IssueLinkButton
                            action={reenviarLinkDoOrcamento.bind(null, link.ulid)}
                            label={M.linkReissue}
                            pendingLabel="Reenviando…"
                            recipientName={link.recipientName}
                          />
                          {link.state === 'active' && (
                            <ActionButton
                              action={revogarLinkDoOrcamento.bind(null, link.ulid)}
                              confirm={M.linkRevokeConfirm(link.recipientName)}
                              confirmLabel={M.linkRevoke}
                              pendingLabel="Revogando…"
                              className="min-h-11 px-3 text-sm"
                            >
                              {M.linkRevoke}
                            </ActionButton>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {page.trail !== null && (
              <Section id="quote-trail" title={M.trailTitle}>
                <p className="mb-2 text-sm text-slate-600 dark:text-slate-300">{M.trailIntro}</p>
                {page.trail.intact ? (
                  <Badge classes={NEUTRAL_BADGE} data-testid="trail-intact">
                    {COMMERCIAL_MESSAGES.trail.intact}
                  </Badge>
                ) : (
                  <Alert type="error" live={false} data-testid="trail-broken">
                    {COMMERCIAL_MESSAGES.trail.broken}
                  </Alert>
                )}
                {page.trail.events.length === 0 ? (
                  <p className="mt-2 text-sm">{M.trailEmpty}</p>
                ) : (
                  <ol className="mt-3 space-y-2">
                    {page.trail.events.map((event) => (
                      <li
                        key={event.seq}
                        className="min-w-0 border-l-2 border-slate-300 pl-3 text-sm dark:border-slate-600"
                      >
                        <p className="font-medium [overflow-wrap:anywhere]">{event.label}</p>
                        <p className="text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                          {[event.actor, M.trailWhen(event.date, event.time), event.ip]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                        <p className="font-mono text-xs text-slate-600 dark:text-slate-400">
                          #{event.seq} · {event.hashShort}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
              </Section>
            )}
          </div>

          <aside className="min-w-0 space-y-6">
            <Section id="quote-acceptance" title={M.acceptanceTitle}>
              {page.acceptance === null ? (
                <p className="text-sm text-slate-600 dark:text-slate-300">Ainda sem aceite.</p>
              ) : (
                <div className="space-y-2 text-sm">
                  <p className="[overflow-wrap:anywhere]">{page.acceptance.line}</p>
                  {page.acceptance.reported && (
                    <Badge classes={NEUTRAL_BADGE}>{M.weakerProofSeal}</Badge>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {page.acceptance.receiptReady ? (
                      <a
                        href={page.acceptance.receiptHref}
                        className="btn-secondary min-h-11 px-3 text-sm"
                        rel="noopener"
                      >
                        {M.receipt}
                      </a>
                    ) : (
                      <p>{M.receiptPreparing}</p>
                    )}
                    {page.acceptance.attachmentHref !== null && (
                      <a
                        href={page.acceptance.attachmentHref}
                        className="btn-secondary min-h-11 px-3 text-sm"
                        rel="noopener"
                      >
                        {M.attachment}
                      </a>
                    )}
                  </div>
                </div>
              )}
            </Section>
            <Section id="quote-contract" title={M.contractTitle}>
              {page.contract !== null ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <NextLink href={page.contract.href} className="underline underline-offset-2">
                    {M.openContract(page.contract.label)}
                  </NextLink>
                  <Badge classes={CONTRACT_STATUS_BADGES[page.contract.status]}>
                    {ContractStatus.label(page.contract.status)}
                  </Badge>
                </div>
              ) : (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  {page.status === 'accepted' && !page.contractRequired
                    ? M.contractNotRequired
                    : M.contractNone}
                </p>
              )}
            </Section>
          </aside>
        </div>
      </PageFeedbackProvider>
    </>
  );
}
