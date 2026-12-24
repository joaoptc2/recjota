import { CopyButton } from '@/components/ui/copy-button';
import { PAYMENT_SCREEN_TEXT as T } from '@/shared/finance-payment-screens';
import type { FinancePixBlockData } from '@/shared/finance-view';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { formatBrl } from '@/shared/rules/money';
import { normalizePixText, PIX_LIMITS } from '@/shared/rules/pix-brcode';

/**
 * Bloco **Pagar com Pix** (ESPEC-FASES-2-4, H.2.5, H.6 e A.19; passo F4-12), da página do link e do
 * portal: o código copia e cola numa caixa selecionável (quem não consegue copiar toca e segura), o
 * **Copiar código Pix** (`CopyButton`, com o aviso de H.2.5 nos dois desfechos), o QR montado no
 * servidor (SVG com fundo branco fixo, `role="img"` e o valor no `aria-label`) — aberto a partir de
 * 640 px e atrás de **Ver QR Code** no celular, sem depender de JavaScript (`<details>`) — e a linha
 * do recebedor para conferir no app do banco (o CNPJ só quando cadastrado em Configurações ›
 * Comercial; o nome como o banco mostra, sem acento e em maiúsculas, igual ao do BR Code). O valor
 * é sempre o saldo de agora.
 */
export function PixBlock({ pix }: { pix: FinancePixBlockData }) {
  const qr = (
    <figure className="mx-auto w-full max-w-60">
      {/* Fundo branco fixo (o leitor do banco precisa do contraste no tema escuro também). */}
      <div
        className="rounded-md border border-slate-300 bg-white p-2 [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
        data-testid="pix-qr"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG montado no servidor a partir da matriz do QR (pixQrSvg), com o rótulo escapado
        dangerouslySetInnerHTML={{ __html: pix.qrSvg }}
      />
      <figcaption className="mt-2 text-center text-xs text-slate-600 dark:text-slate-400">
        {T.qrHint}
      </figcaption>
    </figure>
  );
  return (
    <section
      aria-labelledby="pix-titulo"
      className="card min-w-0 p-4 sm:p-5"
      data-testid="pix-block"
    >
      <h2 id="pix-titulo" className="text-lg font-semibold tracking-tight">
        {T.pixTitle}
      </h2>
      <p className="mt-1 text-sm text-slate-700 tabular-nums dark:text-slate-300">
        {formatBrl(pix.amountCents)}
      </p>
      <div className="mt-4 sm:grid sm:grid-cols-[1fr_auto] sm:gap-6">
        <div className="min-w-0">
          <p id="pix-codigo-rotulo" className="label">
            {T.pixCodeLabel}
          </p>
          <p
            className="rounded-md border border-slate-300 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-900 select-all [overflow-wrap:anywhere] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            data-testid="pix-code"
          >
            {pix.brcode}
          </p>
          <CopyButton
            text={pix.brcode}
            variant="primary"
            className="mt-3 min-h-11 w-full px-4 text-sm sm:w-auto"
            copiedMessage={FINANCE_MESSAGES.pixCopied}
            manualMessage={FINANCE_MESSAGES.pixCopyFailed}
            testId="pix-copy"
          >
            {T.copyPix}
          </CopyButton>
        </div>
        <div className="mt-4 hidden sm:mt-0 sm:block" data-testid="pix-qr-desktop">
          {qr}
        </div>
        <details className="group mt-4 sm:hidden" data-testid="pix-qr-mobile">
          <summary className="btn-secondary min-h-11 w-full cursor-pointer list-none [&::-webkit-details-marker]:hidden">
            {T.showQr}
          </summary>
          <div className="mt-3">{qr}</div>
        </details>
      </div>
      <p
        className="mt-4 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300"
        data-testid="pix-receiver"
      >
        {FINANCE_MESSAGES.receiverCheck(
          normalizePixText(pix.merchantName, PIX_LIMITS.merchantNameMax),
          pix.receiverDocument,
        )}
      </p>
    </section>
  );
}
