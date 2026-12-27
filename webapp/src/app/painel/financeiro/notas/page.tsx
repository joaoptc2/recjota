import type { Metadata } from 'next';
import NextLink from 'next/link';
import { cancelarNota, registrarNota } from '@/app/_actions/finance';
import { ReasonDialog } from '@/components/finance/finance-form';
import { FileUploadForm, InvoiceForm } from '@/components/finance/finance-forms';
import { FinanceFrame } from '@/components/finance/finance-frame';
import { FinanceSection, Money } from '@/components/finance/finance-ui';
import { LinkButton } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Alert, Badge } from '@/components/ui/display';
import { Pagination } from '@/components/ui/pagination';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import {
  assertWholeFinance,
  financeNotice,
  invoiceFilesOf,
  loadInvoiceForm,
} from '@/server/modules/finance/pages';
import { listInvoices, listWithoutInvoice } from '@/server/modules/finance/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { FINANCE_SCREEN_ROUTES, FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import { FINANCE_EMPTY_STATES, FINANCE_PAGE_SIZE, FINANCE_ROUTES } from '@/shared/finance-view';
import { formatBrl } from '@/shared/rules/money';

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertWholeFinance(ctx),
    () => 'Financeiro · Notas',
  );
}

function CopyLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="block text-xs text-slate-600 dark:text-slate-300">{label}</span>
        <span className="font-medium">{value}</span>
      </span>
      <CopyButton
        text={value}
        copiedMessage={`${label} copiado.`}
        aria-label={`Copiar ${label.toLocaleLowerCase('pt-BR')}`}
        className="min-h-11"
      >
        Copiar
      </CopyButton>
    </div>
  );
}

/**
 * `/painel/financeiro/notas` (ESPEC-FASES-2-4, H.2.2-G e E9): "Recebimentos sem nota" (pagos, sem
 * nota e sem "Nota não exigida"), o **Registrar nota emitida** do cliente escolhido (com **Abrir
 * Emissor Nacional ↗** e "Dados para copiar") e as notas registradas, com o PDF e o XML e o
 * **Cancelar nota**. Só owner e admin; o gestor → 403.
 */
export default async function InvoicesPage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const access = await withPageErrors(async () => assertWholeFinance(ctx));
  const [pending, invoices, form] = await withPageErrors(() =>
    Promise.all([
      listWithoutInvoice(ctx, { pagina: query.semnota }),
      listInvoices(ctx, { pagina: query.pagina }),
      loadInvoiceForm(ctx, query.cliente),
    ]),
  );
  const files = await invoiceFilesOf(
    ctx,
    invoices.rows.map((row) => row.ulid),
  );
  const notice = await financeNotice(ctx, query);
  return (
    <FinanceFrame tabs={access.tabs} current="notas" notice={notice} subtitle={T.invoicesTitle}>
      <FinanceSection id="sem-nota" title={T.withoutInvoiceTitle} testId="without-invoice">
        {pending.rows.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {FINANCE_EMPTY_STATES.invoicesEmpty}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {pending.rows.map((row) => (
              <li
                key={row.ulid}
                className="flex min-w-0 flex-col gap-2 rounded-lg border border-slate-200 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:border-slate-700"
              >
                <NextLink
                  href={FINANCE_ROUTES.entry(row.ulid)}
                  prefetch={false}
                  className="min-w-0 text-sm [overflow-wrap:anywhere]"
                >
                  <span className="block font-medium">{row.clientName}</span>
                  <span className="block">
                    {row.code !== null && <span className="font-mono">{row.code} · </span>}
                    {row.description} · {row.competenceLabel}
                  </span>
                  <span className="block text-xs text-slate-600 dark:text-slate-300">
                    <Money cents={row.amountCents} />{' '}
                    {row.paidOnLabel !== null ? `· pago em ${row.paidOnLabel}` : ''}
                  </span>
                </NextLink>
                {access.canManage && (
                  <LinkButton
                    href={`${FINANCE_ROUTES.invoices}?cliente=${row.clientUlid}#registrar-nota`}
                    prefetch={false}
                    variant="secondary"
                    className="min-h-11 px-3 text-sm"
                  >
                    {T.goToInvoices}
                  </LinkButton>
                )}
              </li>
            ))}
          </ul>
        )}
        <Pagination
          page={pending.page}
          totalPages={pending.totalPages}
          basePath={FINANCE_ROUTES.invoices}
          param="semnota"
          perPage={FINANCE_PAGE_SIZE}
          totalItems={pending.total}
        />
      </FinanceSection>

      {form !== null && (
        <FinanceSection
          id="registrar-nota"
          title={`${T.invoiceFormTitle} · ${form.client.name}`}
          testId="register-invoice"
        >
          <div className="mb-4 flex flex-col gap-3">
            <a
              href={FINANCE_SCREEN_ROUTES.emissorNacional}
              target="_blank"
              rel="noopener noreferrer"
              className="self-start text-sm font-medium underline underline-offset-2"
            >
              {T.openEmissor}
            </a>
            <details className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">
                {T.copyData}
              </summary>
              <div className="mt-2 flex flex-col gap-3">
                <CopyLine label="Tomador" value={form.copy.taker} />
                {form.copy.document !== null && (
                  <CopyLine
                    label={form.copy.documentLabel ?? T.copyDocumentFallbackLabel}
                    value={form.copy.document}
                  />
                )}
                {form.copy.personLabel !== null && (
                  <p className="min-w-0 text-sm [overflow-wrap:anywhere]">
                    <span className="block text-xs text-slate-600 dark:text-slate-300">
                      {T.copyPersonKind}
                    </span>
                    <span className="font-medium">{form.copy.personLabel}</span>
                  </p>
                )}
                {form.copy.documentInvalid && (
                  <Alert type="error" live={false} data-testid="invoice-document-invalid">
                    {T.copyDocumentInvalid}
                  </Alert>
                )}
                <CopyLine label="Valor" value={formatBrl(form.copy.amountCents)} />
                <CopyLine label="Descrição" value={form.copy.description} />
                <CopyLine label="Competência" value={form.copy.competence} />
              </div>
            </details>
          </div>
          {form.entries.length === 0 ? (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {FINANCE_EMPTY_STATES.invoicesEmpty}
            </p>
          ) : (
            <InvoiceForm
              action={registrarNota}
              clientUlid={form.client.ulid}
              today={form.today}
              entries={form.entries}
            />
          )}
        </FinanceSection>
      )}

      <FinanceSection
        id="notas-registradas"
        title={T.registeredInvoicesTitle}
        testId="invoices-list"
      >
        {invoices.rows.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">{T.noInvoicesYet}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {invoices.rows.map((row) => (
              <li
                key={row.ulid}
                className="min-w-0 rounded-lg border border-slate-200 px-4 py-3 dark:border-slate-700"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
                    <span className="block font-medium">
                      NFS-e {row.number} · {row.clientName}
                    </span>
                    <span className="block text-xs text-slate-600 dark:text-slate-300">
                      {row.issuedOnLabel} · <Money cents={row.amountCents} /> ·{' '}
                      {row.entryCount === 1 ? '1 título' : `${row.entryCount} títulos`}
                      {row.visibleToClient ? ' · o cliente vê' : ''}
                    </span>
                  </span>
                  <Badge>{row.statusLabel}</Badge>
                </div>
                {(files.get(row.ulid) ?? []).length > 0 && (
                  <ul className="mt-2 flex flex-col gap-1 text-sm">
                    {(files.get(row.ulid) ?? []).map((file) => (
                      <li key={file.ulid}>
                        <a
                          href={file.url}
                          className="underline underline-offset-2 [overflow-wrap:anywhere]"
                        >
                          {file.kindLabel}: {file.originalName}
                        </a>{' '}
                        <span className="text-xs text-slate-600 dark:text-slate-300">
                          ({file.sizeLabel})
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {access.canManage && row.status === 'issued' && (
                  <div className="mt-3 flex flex-col gap-3">
                    <FileUploadForm
                      target="finance_invoice"
                      ownerUlid={row.ulid}
                      kinds={['invoice_pdf', 'invoice_xml']}
                      testId="invoice-upload"
                    />
                    <ReasonDialog
                      action={cancelarNota.bind(null, row.ulid)}
                      trigger={T.invoiceCancel}
                      title={`${T.invoiceCancel} ${row.number}`}
                      reasonLabel={T.invoiceCancelReason}
                      submitLabel={T.invoiceCancel}
                      variant="ghost"
                      testId="invoice-cancel"
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <Pagination
          page={invoices.page}
          totalPages={invoices.totalPages}
          basePath={FINANCE_ROUTES.invoices}
          perPage={FINANCE_PAGE_SIZE}
          totalItems={invoices.total}
        />
      </FinanceSection>
    </FinanceFrame>
  );
}
