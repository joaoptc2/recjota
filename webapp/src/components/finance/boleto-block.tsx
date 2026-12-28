import { Download } from 'lucide-react';
import { CopyButton } from '@/components/ui/copy-button';
import { PAYMENT_SCREEN_TEXT as T } from '@/shared/finance-payment-screens';
import type { FinanceBoletoData } from '@/shared/finance-view';

/**
 * Bloco **Boleto** (ESPEC-FASES-2-4, H.2.5 e H.9; passo F4-12), da página do link e do portal:
 * **Abrir boleto (bb.com.br) ↗** (só `https:`, aba nova, sem `Referer`, com o host à vista para quem
 * paga conferir), a linha digitável numa caixa selecionável com **Copiar linha digitável** e
 * **Baixar boleto (PDF)** quando a agência enviou o arquivo (visível ao cliente). Só aparece o que
 * existe.
 */
export function BoletoBlock({ boleto }: { boleto: FinanceBoletoData }) {
  return (
    <section
      aria-labelledby="boleto-titulo"
      className="card min-w-0 p-4 sm:p-5"
      data-testid="boleto-block"
    >
      <h2 id="boleto-titulo" className="text-lg font-semibold tracking-tight">
        {T.boletoTitle}
      </h2>
      {boleto.line !== null && (
        <div className="mt-3 min-w-0">
          <p id="boleto-linha-rotulo" className="label">
            {T.boletoLineLabel}
          </p>
          <p
            className="rounded-md border border-slate-300 bg-slate-50 p-3 font-mono text-xs text-slate-900 tabular-nums select-all [overflow-wrap:anywhere] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            data-testid="boleto-line"
          >
            {boleto.line}
          </p>
          <CopyButton
            text={boleto.line}
            className="mt-3 min-h-11 w-full px-4 text-sm sm:w-auto"
            copiedMessage={T.boletoLineCopied}
            manualMessage={T.boletoLineCopyFailed}
            testId="boleto-copy"
          >
            {T.copyBoletoLine}
          </CopyButton>
        </div>
      )}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {boleto.url !== null && (
          <a
            href={boleto.url}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
            className="btn-secondary min-h-11 [overflow-wrap:anywhere]"
            data-testid="boleto-open"
          >
            {T.openBoleto(boleto.host)}
            <span aria-hidden="true">↗</span>
            <span className="sr-only">{T.newTab}</span>
          </a>
        )}
        {boleto.fileUrl !== null && (
          <a
            href={boleto.fileUrl}
            rel="noopener"
            className="btn-secondary min-h-11"
            data-testid="boleto-download"
          >
            <Download aria-hidden="true" size={16} className="shrink-0" />
            {T.downloadBoleto}
          </a>
        )}
      </div>
    </section>
  );
}
