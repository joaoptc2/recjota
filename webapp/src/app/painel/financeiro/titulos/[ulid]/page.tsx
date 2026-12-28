import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import {
  cancelarTitulo,
  dispensarNota,
  estornarRecebimento,
  mostrarArquivoAoCliente,
  reabrirTitulo,
  registrarRecebimento,
  removerArquivoFinanceiro,
  salvarTitulo,
  voltarAExigirNota,
} from '@/app/_actions/finance';
import { ActionButton, PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { ChargeSheet } from '@/components/finance/charge-sheet';
import { EditEntryForm } from '@/components/finance/entry-form';
import { ReasonDialog } from '@/components/finance/finance-form';
import { FileUploadForm } from '@/components/finance/finance-forms';
import {
  DetailList,
  FinanceSection,
  FinanceStatusBadge,
  Money,
} from '@/components/finance/finance-ui';
import { PaymentForm } from '@/components/finance/payment-form';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { LinkButton } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { financeNotice, loadEntryPage } from '@/server/modules/finance/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { FINANCE_SCREEN_ROUTES, FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import {
  FINANCE_MESSAGES,
  FINANCE_ROUTES,
  formatCalendarDate,
  paymentDetailsText,
} from '@/shared/finance-view';
import { centsToInput, formatBrl } from '@/shared/rules/money';

type Params = Promise<{ ulid: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(
    () => loadEntryPage(ctx, ulid),
    ({ detail }) => `Financeiro · ${detail.code ?? detail.description}`,
  );
}

/**
 * `/painel/financeiro/titulos/[ulid]` (ESPEC-FASES-2-4, H.7): o detalhe do título — valores,
 * **Registrar recebimento** (ou pagamento), recebimentos com **Estornar**, arquivos (comprovante,
 * boleto) com o envio, a nota (**Nota não exigida**), as cobranças (folha **Cobrar**, lembretes) e o
 * histórico; **Editar**, **Cancelar** e **Reabrir** com motivo. O gestor vê o a receber dos
 * clientes vinculados e só cobra ("Quem registra o recebimento é o financeiro da agência…");
 * título de outro cliente → 403 pela policy; ULID que não existe → 404.
 */
export default async function EntryPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Query;
}) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const query = await searchParams;
  const { detail, extras, access } = await withPageErrors(() => loadEntryPage(ctx, ulid));
  const notice = await financeNotice(ctx, query);
  const receivable = detail.direction === 'receivable';
  const paused = detail.remindersPaused || detail.remindersSnoozedUntil !== null;
  const back = receivable ? FINANCE_ROUTES.receivables() : FINANCE_ROUTES.payables();
  const fileKinds = receivable
    ? (['receipt', 'boleto', 'other'] as const)
    : (['receipt', 'other'] as const);

  return (
    <>
      <BackLink href={back}>{receivable ? T.backToReceivables : T.backToPayables}</BackLink>
      <PageHeader
        className="mt-2"
        titleOnMobile
        title={detail.description}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            {detail.code !== null && <span className="font-mono">{detail.code}</span>}
            <span>
              {receivable ? detail.clientName : (detail.counterpartyName ?? detail.categoryName)}
            </span>
            <FinanceStatusBadge status={detail.displayStatus} label={detail.statusLabel} />
          </span>
        }
      />
      <PageFeedbackProvider initial={notice} consumeUrlNotice>
        <div className="mt-4 flex min-w-0 flex-col gap-4">
          {extras.anonymized && <Alert type="info">{T.anonymized}</Alert>}
          {detail.galleryOrigin !== null && (
            <div
              className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-sm text-slate-700 dark:text-slate-200"
              data-testid="entry-gallery-origin"
            >
              <p className="min-w-0 [overflow-wrap:anywhere]">{detail.galleryOrigin.label}</p>
              {detail.galleryOrigin.href !== null && (
                <LinkButton href={detail.galleryOrigin.href} variant="secondary">
                  Abrir galeria
                </LinkButton>
              )}
            </div>
          )}

          <FinanceSection id="valores" title={T.values} testId="entry-values">
            <DetailList
              items={[
                { label: T.amountLabel, value: <Money cents={detail.amountCents} /> },
                { label: T.paidLabel, value: <Money cents={detail.paidCents} /> },
                { label: T.balanceLabel, value: <Money cents={detail.balanceCents} /> },
                { label: T.dueLabel, value: formatCalendarDate(detail.dueOn) },
                { label: T.competenceLabel, value: detail.competenceLabel },
                { label: T.categoryLabel, value: detail.categoryName },
                detail.accountName !== null && { label: T.accountLabel, value: detail.accountName },
                detail.installment !== null && { label: 'Parcela', value: detail.installment },
                !receivable &&
                  detail.clientName !== null && { label: T.clientField, value: detail.clientName },
                detail.jobLabel !== null && { label: T.jobLabel, value: detail.jobLabel },
                detail.notes !== null && {
                  label: T.notesLabel,
                  value: <span className="whitespace-pre-line">{detail.notes}</span>,
                },
              ]}
            />
            <div className="mt-4 flex flex-wrap gap-2">
              {detail.can.collect && (
                <ChargeSheet
                  entryUlid={detail.ulid}
                  clientUlid={detail.clientUlid}
                  description={detail.description}
                  balanceText={formatBrl(detail.balanceCents)}
                  hasChargeContact={extras.hasChargeContact}
                  hasChargeEmail={extras.hasChargeEmail}
                  remindersPaused={paused}
                  canEditContact
                />
              )}
              {detail.can.cancel && (
                <ReasonDialog
                  action={cancelarTitulo.bind(null, detail.ulid, detail.lockVersion)}
                  trigger={T.cancelEntry}
                  title={T.cancelEntry}
                  description={
                    detail.paidCents > 0
                      ? `${FINANCE_MESSAGES.cancelHelp} ${FINANCE_MESSAGES.cancelPartial(detail.paidCents, detail.balanceCents)}`
                      : FINANCE_MESSAGES.cancelHelp
                  }
                  reasonLabel={T.cancelReason}
                  submitLabel={T.cancelEntry}
                  testId="entry-cancel"
                />
              )}
              {detail.can.reopen && (
                <ReasonDialog
                  action={reabrirTitulo.bind(null, detail.ulid, detail.lockVersion)}
                  trigger={T.reopenEntry}
                  title={T.reopenEntry}
                  reasonLabel={T.reopenReason}
                  submitLabel={T.reopenEntry}
                  submitVariant="primary"
                  testId="entry-reopen"
                />
              )}
            </div>
          </FinanceSection>

          {detail.can.registerPayment ? (
            <FinanceSection
              id="registrar"
              title={receivable ? T.paymentTitle : T.payablePaymentTitle}
              testId="entry-register"
            >
              <PaymentForm
                action={registrarRecebimento.bind(null, detail.ulid)}
                entryUlid={detail.ulid}
                direction={detail.direction}
                amountCents={detail.amountCents}
                paidCents={detail.paidCents}
                today={extras.today}
                idempotencyKey={randomUUID()}
                accounts={extras.paymentAccounts}
                defaultAccountUlid={
                  extras.paymentAccounts.some((a) => a.ulid === extras.accountUlid)
                    ? extras.accountUlid
                    : null
                }
                defaultMethod={extras.paymentMethod}
              />
            </FinanceSection>
          ) : (
            receivable &&
            detail.status === 'open' &&
            !access.canManage && (
              <p
                className="text-sm text-slate-700 dark:text-slate-200"
                data-testid="manager-cannot-register"
              >
                {FINANCE_MESSAGES.managerCannotRegister}
              </p>
            )
          )}

          <FinanceSection
            id="recebimentos"
            title={receivable ? T.paymentsTitle : T.payablePaymentsTitle}
            testId="entry-payments"
          >
            {detail.payments.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {receivable ? T.noPayments : T.noPayablePayments}
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {detail.payments.map((payment) => (
                  <li
                    key={payment.ulid}
                    className="flex min-w-0 flex-col gap-2 rounded-lg border border-slate-200 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:border-slate-700"
                    data-testid="payment-row"
                  >
                    <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
                      <span className="block font-medium">
                        <Money cents={payment.cashCents} /> · {formatCalendarDate(payment.paidOn)} ·{' '}
                        {payment.methodLabel}
                        {payment.voided && (
                          <span className="ml-2 badge bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                            {T.voided}
                          </span>
                        )}
                      </span>
                      {paymentDetailsText(payment) !== '' && (
                        <span className="block text-xs text-slate-600 dark:text-slate-300">
                          {paymentDetailsText(payment)}
                        </span>
                      )}
                    </span>
                    {detail.can.voidPayment && !payment.voided && (
                      <ReasonDialog
                        action={estornarRecebimento.bind(null, payment.ulid)}
                        trigger={T.void}
                        title={T.void}
                        description={
                          detail.invoiceNumber !== null
                            ? `${FINANCE_MESSAGES.voidConfirm} ${FINANCE_MESSAGES.voidWithInvoice(detail.invoiceNumber)}`
                            : FINANCE_MESSAGES.voidConfirm
                        }
                        reasonLabel={T.voidReason}
                        submitLabel={T.void}
                        testId="payment-void"
                        payment
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </FinanceSection>

          <FinanceSection id="arquivos" title={T.filesTitle} testId="entry-files">
            {detail.files.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">{T.noFiles}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {detail.files.map((file) => (
                  <li
                    key={file.ulid}
                    className="flex min-w-0 flex-col gap-2 rounded-lg border border-slate-200 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:border-slate-700"
                  >
                    <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
                      <a href={file.url} className="font-medium underline underline-offset-2">
                        {file.originalName}
                      </a>
                      <span className="block text-xs text-slate-600 dark:text-slate-300">
                        {file.kindLabel} · {file.sizeLabel} ·{' '}
                        {file.visibleToClient ? T.fileVisible : T.fileHidden}
                      </span>
                    </span>
                    {detail.can.manageFiles && (
                      <span className="flex flex-wrap gap-2">
                        {receivable && (
                          <ActionButton
                            action={mostrarArquivoAoCliente.bind(
                              null,
                              file.ulid,
                              !file.visibleToClient,
                            )}
                            className="min-h-11 px-3 text-sm"
                          >
                            {file.visibleToClient ? T.hideFromClient : T.showToClient}
                          </ActionButton>
                        )}
                        <ActionButton
                          action={removerArquivoFinanceiro.bind(null, file.ulid)}
                          confirm={T.removeConfirm}
                          confirmLabel={T.remove}
                          className="min-h-11 px-3 text-sm"
                          variant="ghost"
                        >
                          {T.remove}
                        </ActionButton>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {detail.can.manageFiles && (
              <div className="mt-4 border-t border-slate-200 pt-4 dark:border-slate-700">
                <FileUploadForm target="finance_entry" ownerUlid={detail.ulid} kinds={fileKinds} />
              </div>
            )}
          </FinanceSection>

          {receivable && (
            <FinanceSection id="nota" title={T.invoiceTitle} testId="entry-invoice">
              <p className="text-sm text-slate-700 dark:text-slate-200">
                {detail.invoiceNumber !== null
                  ? T.invoiceRegisteredAs(detail.invoiceNumber)
                  : detail.invoiceWaivedReason !== null
                    ? T.invoiceWaivedAs(detail.invoiceWaivedReason)
                    : T.invoiceNone}
              </p>
              {detail.can.manageInvoice && detail.invoiceNumber === null && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {detail.invoiceWaivedReason === null ? (
                    <>
                      {detail.status === 'paid' && detail.clientUlid !== null && (
                        <LinkButton
                          href={`${FINANCE_ROUTES.invoices}?cliente=${detail.clientUlid}#registrar-nota`}
                          prefetch={false}
                          variant="secondary"
                          className="min-h-11 px-3 text-sm"
                        >
                          {T.goToInvoices}
                        </LinkButton>
                      )}
                      <ReasonDialog
                        action={dispensarNota.bind(null, detail.ulid)}
                        trigger={T.waiveInvoice}
                        title={T.waiveInvoice}
                        reasonLabel={T.waiveReason}
                        submitLabel={T.waiveInvoice}
                        submitVariant="primary"
                        variant="ghost"
                        testId="invoice-waive"
                      />
                    </>
                  ) : (
                    <ActionButton
                      action={voltarAExigirNota.bind(null, detail.ulid)}
                      className="min-h-11 px-3 text-sm"
                    >
                      {T.clearWaiver}
                    </ActionButton>
                  )}
                </div>
              )}
            </FinanceSection>
          )}

          {receivable && (
            <FinanceSection id="cobrancas" title={T.collectionsTitle} testId="entry-collections">
              {detail.remindersPaused && <p className="mb-2 text-sm">{T.remindersPaused}</p>}
              {detail.remindersSnoozedUntil !== null && (
                <p className="mb-2 text-sm">{T.remindersSnoozed(detail.remindersSnoozedUntil)}</p>
              )}
              {detail.collections.length === 0 ? (
                <p className="text-sm text-slate-600 dark:text-slate-300">{T.noCollections}</p>
              ) : (
                <ul className="flex flex-col gap-1 text-sm">
                  {detail.collections.map((row, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: lista só de leitura, sem estado, na ordem do servidor.
                    <li key={`${row.atLabel}-${index}`} className="[overflow-wrap:anywhere]">
                      <span className="font-medium">{row.kindLabel}</span> · {row.atLabel}
                      {row.actorName !== null ? ` · ${row.actorName}` : ''}
                      {row.message !== null && (
                        <span className="block text-slate-700 dark:text-slate-200">
                          {row.message}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {detail.can.recordContact && detail.clientUlid !== null && (
                <NextLink
                  href={FINANCE_SCREEN_ROUTES.clientFinance(detail.clientUlid)}
                  prefetch={false}
                  className="mt-3 inline-block text-sm font-medium underline underline-offset-2"
                >
                  {T.editChargeContact}
                </NextLink>
              )}
            </FinanceSection>
          )}

          {detail.can.update && (
            <details className="card min-w-0 p-4" data-testid="entry-edit">
              <summary className="min-h-11 cursor-pointer py-2 text-base font-semibold">
                {T.editTitle}
              </summary>
              <div className="mt-3">
                <EditEntryForm
                  action={salvarTitulo.bind(null, detail.ulid)}
                  categories={extras.categories.map((category) => ({
                    ulid: category.ulid,
                    name: category.name,
                    kind: category.kind,
                  }))}
                  accounts={extras.editAccounts}
                  initial={{
                    direction: detail.direction,
                    lockVersion: detail.lockVersion,
                    counterpartyName: detail.counterpartyName ?? '',
                    categoryUlid: extras.categoryUlid ?? '',
                    accountUlid: extras.accountUlid ?? '',
                    description: detail.description,
                    notes: detail.notes ?? '',
                    jobLabel: detail.jobLabel ?? '',
                    amount: centsToInput(detail.amountCents),
                    competence: detail.competence,
                    dueOn: detail.dueOn,
                    clientVisible: extras.clientVisible,
                    boletoUrl: extras.boletoUrl ?? '',
                    boletoLine: extras.boletoLine ?? '',
                    paymentMethod: extras.paymentMethod ?? '',
                  }}
                />
              </div>
            </details>
          )}

          <FinanceSection id="historico" title={T.historyTitle} testId="entry-history">
            {detail.events.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">{T.noHistory}</p>
            ) : (
              <ol className="flex flex-col gap-1 text-sm">
                {detail.events.map((event, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: lista só de leitura, sem estado, na ordem do servidor.
                  <li key={`${event.atLabel}-${index}`} className="[overflow-wrap:anywhere]">
                    <span className="font-medium">{event.eventLabel}</span> · {event.atLabel} ·{' '}
                    {event.actorLabel}
                    {event.reason !== null && (
                      <span className="block text-slate-700 dark:text-slate-200">
                        {event.reason}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </FinanceSection>
        </div>
      </PageFeedbackProvider>
    </>
  );
}
