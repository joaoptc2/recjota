import type { Metadata } from 'next';
import NextLink from 'next/link';
import {
  cancelarContrato,
  confirmarAssinaturaDaAgencia,
  corrigirContrato,
  gerarPdfDoContratoDeNovo,
  lembrarSignatario,
  pedirCodigoDaAgencia,
  trocarEmailDoSignatario,
} from '@/app/_actions/commercial-documents';
import { AgencySignature } from '@/components/commercial/contract/agency-signature';
import { IssueLinkButton } from '@/components/commercial/issue-link-button';
import { ActionButton, PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { ActionFormDialog } from '@/components/galleries/admin/action-form-dialog';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Alert, Badge, Card, LinkButton, NEUTRAL_BADGE } from '@/components/ui';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import {
  contractPageTitle,
  loadContractDetailPage,
} from '@/server/modules/commercial/contract-screens';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { COMMERCIAL_ROUTES, CONTRACT_STATUS_BADGES } from '@/shared/commercial-view';
import { ContractStatus } from '@/shared/enums/contract-status';
import { panelNoticeText } from '@/shared/panel-notices';
import { CONTRACT_SCREEN_MESSAGES as M } from '@/shared/rules/commercial/agency-screens';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';

type Params = Promise<{ ulid: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(() => loadContractDetailPage(ctx, ulid), contractPageTitle);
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

/**
 * `/painel/comercial/contratos/[ulid]` (ESPEC-FASES-2-4, G.2.4 e G.6; passo C10b): a situação, as
 * assinaturas na ordem (RecJota primeiro), **Assinar pela RecJota** com o código do e-mail do
 * representante, lembrar e trocar o e-mail do signatário, os PDFs (enviado e assinado), o código
 * de verificação, a trilha e as ações (editar rascunho, corrigir, cancelar). Minuta contrato-v1,
 * a revisar com o advogado: a página não promete validade de cartório.
 */
export default async function ContractDetailPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Query;
}) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const query = await searchParams;
  const page = await withPageErrors(() => loadContractDetailPage(ctx, ulid));
  const contratante = page.signers.find((signer) => signer.party === 'contratante') ?? null;

  return (
    <>
      <BackLink href={page.quote.href}>{`Orçamento ${page.quote.number}`}</BackLink>
      <PageFeedbackProvider initial={panelNoticeText(query.aviso)} consumeUrlNotice>
        <PageHeader
          titleOnMobile
          title={page.title}
          subtitle={`${page.label} · v${page.version}`}
        />
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
          <Badge classes={CONTRACT_STATUS_BADGES[page.status]} data-testid="contract-status">
            {ContractStatus.label(page.status)}
          </Badge>
          {page.clientName !== null &&
            (page.clientHref === null ? (
              <span>{page.clientName}</span>
            ) : (
              <NextLink href={page.clientHref} className="underline underline-offset-2">
                {page.clientName}
              </NextLink>
            ))}
          <span>{M.totalsLine(page.totals.totalOnceCents, page.totals.totalMonthlyCents)}</span>
        </div>
        <Alert type="info" className="mt-4" live={false}>
          {M.legalNote}
        </Alert>
        {page.restoreBlocked !== null && (
          <Alert type="error" className="mt-4" live={false}>
            {page.restoreBlocked}
          </Alert>
        )}

        <div className="mt-6 grid min-w-0 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-6">
            <Section id="contract-signers" title={M.signersTitle}>
              {page.deadlineLine !== null && (
                <p className="mb-2 text-sm text-slate-700 dark:text-slate-200">
                  {page.deadlineLine}
                </p>
              )}
              {page.completedLine !== null && (
                <p className="mb-2 text-sm font-medium" data-testid="contract-completed">
                  {page.completedLine}
                </p>
              )}
              <ul className="space-y-2">
                {page.signers.map((signer) => (
                  <li
                    key={signer.ulid}
                    className="card min-w-0 space-y-2 p-4"
                    data-testid="contract-signer"
                  >
                    <p className="eyebrow">{signer.partyLabel}</p>
                    <p className="font-medium [overflow-wrap:anywhere]">
                      {signer.name}
                      {signer.roleTitle !== null && ` · ${signer.roleTitle}`}
                    </p>
                    <p className="text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                      {signer.email}
                    </p>
                    <p className="text-sm">{signer.statusLine}</p>
                    {page.can.manageSigners &&
                      signer.status === 'pending' &&
                      signer.party === 'contratante' && (
                        <div className="flex flex-wrap items-start gap-2">
                          {signer.turn && (
                            <IssueLinkButton
                              action={lembrarSignatario.bind(null, signer.ulid)}
                              label={M.remind}
                              pendingLabel="Enviando…"
                              recipientName={signer.name}
                            />
                          )}
                          <ActionFormDialog
                            triggerLabel={M.replaceEmail}
                            triggerClassName="min-h-11 px-3 text-sm"
                            title={M.replaceEmail}
                            action={trocarEmailDoSignatario.bind(null, signer.ulid)}
                            idPrefix={`trocar-email-${signer.ulid}`}
                            fields={[
                              {
                                name: 'email',
                                label: M.replaceEmailLabel,
                                maxLength: 254,
                                autoComplete: 'email',
                                required: true,
                              },
                            ]}
                            submitLabel={M.replaceEmail}
                            pendingLabel="Salvando…"
                          />
                        </div>
                      )}
                  </li>
                ))}
              </ul>
              <div className="mt-4">
                {page.agencyTurnIsMine ? (
                  <Card className="p-4" data-testid="agency-sign">
                    <AgencySignature
                      contratanteName={contratante?.name ?? 'o contratante'}
                      requestCode={pedirCodigoDaAgencia.bind(null, page.contractUlid)}
                      confirm={confirmarAssinaturaDaAgencia.bind(null, page.contractUlid)}
                    />
                  </Card>
                ) : page.agencyWaitingFor !== null ? (
                  <p
                    className="text-sm text-slate-700 dark:text-slate-200"
                    data-testid="agency-waiting"
                  >
                    {M.agencyWaiting(page.agencyWaitingFor)}
                  </p>
                ) : null}
              </div>
            </Section>

            {page.trail !== null && (
              <Section id="contract-trail" title="Trilha">
                {page.trail.intact ? (
                  <Badge classes={NEUTRAL_BADGE} data-testid="trail-intact">
                    {COMMERCIAL_MESSAGES.trail.intact}
                  </Badge>
                ) : (
                  <Alert type="error" live={false} data-testid="trail-broken">
                    {COMMERCIAL_MESSAGES.trail.broken}
                  </Alert>
                )}
                <ol className="mt-3 space-y-2">
                  {page.trail.events.map((event) => (
                    <li
                      key={event.seq}
                      className="min-w-0 border-l-2 border-slate-300 pl-3 text-sm dark:border-slate-600"
                    >
                      <p className="font-medium [overflow-wrap:anywhere]">{event.label}</p>
                      <p className="text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                        {[event.actor, `${event.date} às ${event.time}`, event.ip]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      <p className="font-mono text-xs text-slate-600 dark:text-slate-400">
                        #{event.seq} · {event.hashShort}
                      </p>
                    </li>
                  ))}
                </ol>
              </Section>
            )}
          </div>

          <aside className="min-w-0 space-y-6">
            <Section id="contract-actions" title="Ações">
              <div className="flex flex-wrap gap-2">
                {page.can.edit && (
                  <LinkButton
                    href={COMMERCIAL_ROUTES.contractEdit(page.contractUlid)}
                    className="min-h-11"
                  >
                    {M.editDraft}
                  </LinkButton>
                )}
                {page.can.correct && (
                  <ActionFormDialog
                    triggerLabel={M.correct}
                    triggerClassName="min-h-11 px-3 text-sm"
                    title={M.correct}
                    action={corrigirContrato.bind(
                      null,
                      page.contractUlid,
                      page.contractLockVersion,
                    )}
                    idPrefix="corrigir-contrato"
                    fields={[
                      {
                        name: 'reason',
                        label: M.correctReason,
                        kind: 'textarea',
                        maxLength: 500,
                        required: true,
                      },
                    ]}
                    submitLabel={M.correct}
                    pendingLabel="Abrindo…"
                  />
                )}
                {page.can.cancel && (
                  <ActionFormDialog
                    triggerLabel={M.cancel}
                    triggerClassName="min-h-11 px-3 text-sm"
                    title={M.cancel}
                    action={cancelarContrato.bind(null, page.contractUlid)}
                    idPrefix="cancelar-contrato"
                    fields={[
                      {
                        name: 'reason',
                        label: M.cancelReason,
                        kind: 'textarea',
                        maxLength: 500,
                        required: true,
                      },
                    ]}
                    submitLabel={M.cancel}
                    submitVariant="danger"
                    pendingLabel="Cancelando…"
                  />
                )}
              </div>
            </Section>
            <Section id="contract-pdfs" title="Documentos">
              <div className="space-y-3 text-sm">
                {(
                  [
                    ['enviado', M.sentPdf, page.sentPdf],
                    ['assinado', M.signedPdf, page.signedPdf],
                  ] as const
                ).map(([kind, label, pdf]) =>
                  pdf.status === null ? null : (
                    <div key={kind} className="flex flex-wrap items-center gap-2">
                      {pdf.href !== null ? (
                        <a
                          href={pdf.href}
                          className="btn-secondary min-h-11 px-3 text-sm"
                          rel="noopener"
                        >
                          {label}
                        </a>
                      ) : (
                        <p>{`${label}: ${M.pdfPreparing}`}</p>
                      )}
                      {page.can.regeneratePdf && pdf.status === 'failed' && (
                        <ActionButton
                          action={gerarPdfDoContratoDeNovo.bind(null, page.contractUlid, kind)}
                          pendingLabel="Pedindo…"
                          className="min-h-11 px-3 text-sm"
                        >
                          {M.pdfRetry}
                        </ActionButton>
                      )}
                    </div>
                  ),
                )}
                {page.verificationCode !== null && (
                  <div data-testid="contract-verification">
                    <p className="font-mono [overflow-wrap:anywhere]">
                      {M.verification(page.verificationCode)}
                    </p>
                    <p className="text-slate-600 dark:text-slate-300">{M.verificationHint}</p>
                  </div>
                )}
              </div>
            </Section>
            {page.links.length > 0 && (
              <Section id="contract-links" title="Links de assinatura">
                <ul className="space-y-1 text-sm">
                  {page.links.map((link) => (
                    <li
                      key={`${link.recipient}-${link.state}-${link.opens}`}
                      className="[overflow-wrap:anywhere]"
                    >
                      {`${link.recipient} · ${link.state === 'active' ? 'Ativo' : link.state === 'revoked' ? 'Desativado' : 'Vencido'} · ${link.opens === 0 ? 'ainda não aberto' : `aberto ${link.opens}×`}`}
                    </li>
                  ))}
                </ul>
              </Section>
            )}
          </aside>
        </div>
      </PageFeedbackProvider>
    </>
  );
}
