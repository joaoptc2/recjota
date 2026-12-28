import { Download } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/components/ui/cn';
import { PAYMENT_SCREEN_TEXT as T } from '@/shared/finance-payment-screens';
import { formatBrl } from '@/shared/rules/money';

/**
 * Valor em destaque das telas de pagamento do cliente (ESPEC-FASES-2-4, H.2.5 e H.2.6; passo
 * F4-12): o rótulo ("Valor a pagar"), o saldo em Inter Tight e o vencimento ("Vence em 10/01/2027"
 * ou "Venceu em 10/01/2027 (há 5 dias)"). Vencido vai em REC RED (o único acento), sempre com o
 * texto — a cor nunca é a única pista.
 */
export function ChargeAmount({
  label,
  amountCents,
  dueText,
  overdue,
  children,
}: {
  label: string;
  amountCents: number;
  dueText: string | null;
  overdue: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="card mt-4 p-5" data-testid="charge-amount">
      <p className="eyebrow">{label}</p>
      <p
        className="mt-1 font-display text-3xl font-semibold tracking-tight tabular-nums text-slate-950 dark:text-slate-50"
        data-testid="charge-balance"
      >
        {formatBrl(amountCents)}
      </p>
      {dueText !== null && (
        <p
          className={cn(
            'mt-1 text-sm font-medium [overflow-wrap:anywhere]',
            overdue ? 'text-brand-700 dark:text-brand-300' : 'text-slate-700 dark:text-slate-300',
          )}
          data-testid="charge-due"
        >
          {dueText}
        </p>
      )}
      {children}
    </div>
  );
}

/** "Venceu em …" (o texto da cobrança) → vencido. */
export function isOverdueText(dueText: string): boolean {
  return dueText.startsWith('Venceu');
}

/**
 * Arquivos que a agência marcou "Mostrar ao cliente" (comprovante, nota) e o PDF da nota: links de
 * download (o servidor manda como anexo). Lista vazia e sem nota → nada.
 */
export function ChargeFiles({
  files,
  invoicePdfUrl,
}: {
  files: ReadonlyArray<{ ulid: string; kindLabel: string; url: string }>;
  invoicePdfUrl: string | null;
}) {
  if (files.length === 0 && invoicePdfUrl === null) {
    return null;
  }
  return (
    <section aria-labelledby="arquivos-titulo" className="mt-6" data-testid="charge-files">
      <h2 id="arquivos-titulo" className="text-sm font-semibold">
        {T.filesTitle}
      </h2>
      <ul className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {invoicePdfUrl !== null && (
          <li>
            <a
              href={invoicePdfUrl}
              className="btn-secondary min-h-11 w-full sm:w-auto"
              data-testid="charge-invoice-pdf"
            >
              <Download aria-hidden="true" size={16} strokeWidth={1.7} className="shrink-0" />
              {T.invoicePdf}
            </a>
          </li>
        )}
        {files.map((file) => (
          <li key={file.ulid}>
            <a
              href={file.url}
              className="btn-secondary min-h-11 w-full [overflow-wrap:anywhere] sm:w-auto"
              data-testid="charge-file"
            >
              <Download aria-hidden="true" size={16} strokeWidth={1.7} className="shrink-0" />
              {T.downloadFile(file.kindLabel)}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
