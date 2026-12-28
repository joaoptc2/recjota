'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { ActionResult } from '@/server/lib/action-result';
import type {
  AcceptanceDoneData,
  CodeSentData,
} from '@/server/modules/commercial/quote-accept-actions';
import { QUOTE_SCREEN_MESSAGES as M } from '@/shared/rules/commercial/quote-screens';
import { QuoteAcceptance, type QuoteAcceptanceProps } from './quote-acceptance';

/**
 * "Aceitar orçamento" no portal (ESPEC-FASES-2-4, G.2.7; passo C11a): o mesmo fluxo do link, com
 * o código no e-mail da conta. O botão abre o painel com o passo 1; "Voltar" fecha e devolve o
 * foco ao botão.
 */
export function PortalQuoteAccept({
  accept,
}: {
  accept: Omit<QuoteAcceptanceProps, 'onClose' | 'requestCode' | 'confirm'> & {
    requestCode: (previous: null, formData: FormData) => Promise<ActionResult<CodeSentData>>;
    confirm: (previous: null, formData: FormData) => Promise<ActionResult<AcceptanceDoneData>>;
  };
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  if (!open) {
    return (
      <Button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(true)}
        className="min-h-11 w-full sm:w-auto"
        data-testid="quote-accept"
      >
        {M.accept}
      </Button>
    );
  }
  return (
    <section className="card p-5 sm:p-6" data-testid="quote-accept-panel">
      <QuoteAcceptance
        {...accept}
        onClose={() => {
          setOpen(false);
          window.requestAnimationFrame(() => buttonRef.current?.focus());
        }}
      />
    </section>
  );
}
