'use client';

import { useRef, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Alert } from '@/components/ui/display';
import { WhatsAppButton } from '@/components/ui/whatsapp-button';
import type { ActionResult } from '@/server/lib/action-result';
import type { IssuedLinkData } from '@/server/modules/commercial/agency-screen-actions';
import { QUOTE_EDITOR_MESSAGES as M } from '@/shared/rules/commercial/agency-screens';
import { QUOTE_CONNECTION_MESSAGES } from '@/shared/rules/commercial/quote-screens';

/**
 * "Reenviar link" do orçamento e "Lembrar signatário" do contrato (passo C10b): a ação emite um
 * link novo (o e-mail sai pela fila) e devolve o link **só neste instante**, para "Abrir WhatsApp"
 * e "Copiar link" ao lado do botão. A mensagem do servidor fica junto, numa região viva.
 */
export function IssueLinkButton({
  action,
  label,
  pendingLabel,
  recipientName,
  testId,
}: {
  action: () => Promise<ActionResult<IssuedLinkData>>;
  label: string;
  pendingLabel: string;
  recipientName: string;
  testId?: string;
}) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ActionResult<IssuedLinkData> | null>(null);
  const messageRef = useRef<HTMLDivElement>(null);

  function run() {
    if (pending) {
      return;
    }
    startTransition(async () => {
      const outcome = await callActionSafely(() => action(), QUOTE_CONNECTION_MESSAGES);
      setResult(outcome);
    });
  }

  const data = result?.ok ? (result.data ?? null) : null;
  return (
    <div className="min-w-0 space-y-2" data-testid={testId}>
      <Button
        variant="secondary"
        className="min-h-11 px-3 text-sm"
        pending={pending}
        pendingLabel={pendingLabel}
        onClick={run}
      >
        {label}
      </Button>
      <div ref={messageRef} aria-live="polite">
        {result !== null && (
          <Alert type={result.ok ? 'success' : 'error'} live={false}>
            {result.message}
          </Alert>
        )}
      </div>
      {data !== null && data.url !== null && (
        <div className="flex flex-wrap gap-2">
          {data.whatsAppUrl !== null && (
            <WhatsAppButton href={data.whatsAppUrl} aria-label={M.whatsAppOf(recipientName)}>
              {M.openWhatsApp}
            </WhatsAppButton>
          )}
          <CopyButton
            text={data.url}
            copiedMessage={M.linkCopied}
            aria-label={M.copyLinkOf(recipientName)}
          >
            {M.copyLink}
          </CopyButton>
        </div>
      )}
    </div>
  );
}
