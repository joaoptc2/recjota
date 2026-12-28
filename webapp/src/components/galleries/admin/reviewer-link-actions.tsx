'use client';

import { useId, useState, useTransition } from 'react';
import { copiarLinkDaPessoa, gerarLinkNovo, whatsAppDaPessoa } from '@/app/_actions/galleries';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { CopyButton } from '@/components/ui/copy-button';
import { WhatsAppButton } from '@/components/ui/whatsapp-button';

/**
 * Ações do link de uma pessoa (F.2.1-D/E): **Copiar link**, **Enviar pelo WhatsApp** e **Gerar
 * link novo** (com "Enviar por e-mail" quando a pessoa tem e-mail). O link nunca vai no HTML da
 * página: copiar e o WhatsApp buscam o link no clique, e o "Gerar link novo" mostra o link novo
 * uma vez, para copiar na hora (o anterior deixa de valer).
 */
export function ReviewerLinkActions({
  reviewerUlid,
  name,
  hasEmail,
  hasLink,
  canIssue,
}: {
  reviewerUlid: string;
  name: string;
  hasEmail: boolean;
  /** Tem link ativo (copiar e WhatsApp só com link). */
  hasLink: boolean;
  /** Galeria publicada e não encerrada (gerar link só então). */
  canIssue: boolean;
}) {
  const show = usePageFeedback();
  const [issued, setIssued] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const issuedId = useId();

  function issue(sendEmail: boolean) {
    startTransition(async () => {
      const result = await callActionSafely(() => gerarLinkNovo(reviewerUlid, sendEmail));
      show(result);
      if (result.ok && 'data' in result && result.data !== undefined) {
        setIssued(result.data.url);
      }
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {hasLink && (
          <>
            <CopyButton
              aria-label={`Copiar link de ${name}`}
              copiedMessage="Link copiado. Mande só para esta pessoa."
              fallbackLabel={`Link de ${name}`}
              resolveText={async () => {
                const result = await callActionSafely(() => copiarLinkDaPessoa(reviewerUlid));
                return result.ok && 'data' in result && result.data !== undefined
                  ? { ok: true, text: result.data.text, message: result.message }
                  : { ok: false, message: result.message };
              }}
            >
              Copiar link
            </CopyButton>
            <WhatsAppButton
              aria-label={`Enviar o link pelo WhatsApp para ${name}`}
              resolveHref={async () => {
                const result = await callActionSafely(() => whatsAppDaPessoa(reviewerUlid));
                return result.ok && 'data' in result && result.data !== undefined
                  ? { ok: true, href: result.data.href }
                  : { ok: false, message: result.message };
              }}
            />
          </>
        )}
        {canIssue && (
          <ConfirmButton
            className="px-3 py-1.5 text-xs"
            title={`Gerar link novo para ${name}?`}
            description="O link anterior desta pessoa deixa de valer na hora. Mande o link novo para ela."
            confirmLabel="Gerar link novo"
            confirmVariant="primary"
            cancelLabel="Voltar"
            pendingLabel="Gerando…"
            disabled={pending}
            onConfirm={() => issue(false)}
          >
            Gerar link novo
          </ConfirmButton>
        )}
        {canIssue && hasEmail && (
          <ConfirmButton
            className="px-3 py-1.5 text-xs"
            title={`Enviar um link novo por e-mail para ${name}?`}
            description="Geramos um link novo e mandamos por e-mail. O link anterior desta pessoa deixa de valer."
            confirmLabel="Gerar e enviar"
            confirmVariant="primary"
            cancelLabel="Voltar"
            pendingLabel="Enviando…"
            disabled={pending}
            onConfirm={() => issue(true)}
          >
            Enviar por e-mail
          </ConfirmButton>
        )}
      </div>
      {issued !== null && (
        <div
          className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/60"
          data-testid="issued-gallery-link"
        >
          <p id={issuedId} className="font-medium">
            Link novo de {name} (aparece só agora):
          </p>
          <p className="mt-1 font-mono text-xs break-all">{issued}</p>
          <div className="mt-2">
            <CopyButton text={issued} aria-label={`Copiar o link novo de ${name}`}>
              Copiar link novo
            </CopyButton>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * "Lembrar pelo WhatsApp" (aba Atividade, F.2.1-F): a mesma mensagem pronta com o link da pessoa,
 * buscada no clique (o link não vai no HTML).
 */
export function ReviewerWhatsAppButton({
  reviewerUlid,
  name,
  label = 'Lembrar pelo WhatsApp',
}: {
  reviewerUlid: string;
  name: string;
  label?: string;
}) {
  return (
    <WhatsAppButton
      aria-label={`${label}: ${name}`}
      resolveHref={async () => {
        const result = await callActionSafely(() => whatsAppDaPessoa(reviewerUlid));
        return result.ok && 'data' in result && result.data !== undefined
          ? { ok: true, href: result.data.href }
          : { ok: false, message: result.message };
      }}
    >
      {label}
    </WhatsAppButton>
  );
}
