'use client';

import type { ActionResult } from '@/server/lib/action-result';
import {
  QUOTE_ACCEPT_FIELDS as F,
  QUOTE_SCREEN_MESSAGES as M,
} from '@/shared/rules/commercial/quote-screens';
import { TextResponseForm } from './public-quote-response';

/**
 * "Pedir versão atualizada" (vencido) e "Pedir o link novo" (substituído) na página pública
 * (ESPEC-FASES-2-4, G.2.5 item 9; passo C11a): recado opcional; um pedido por link por dia (o
 * segundo responde com o texto do servidor, "Seu pedido já foi enviado hoje").
 */
export function PublicRenewalForm({
  title,
  action,
}: {
  title: string;
  action: (previous: null, formData: FormData) => Promise<ActionResult>;
}) {
  return (
    <TextResponseForm
      title={title}
      label={M.renewalNoteLabel}
      name={F.message}
      required={false}
      submitLabel={title}
      action={action}
      onDone={() => undefined}
      testId="quote-renewal"
      focusOnMount={false}
    />
  );
}
