'use server';

import type { ActionResult } from '@/server/lib/action-result';
import {
  notifyPaidByLinkAction,
  notifyPaidInPortalAction,
} from '@/server/modules/finance/payment-pages';

/**
 * Server Actions do "Já paguei" (ESPEC-FASES-2-4, H.2.5 e H.2.6; passo F4-12): pelo link de
 * cobrança (`/pagar/[token]`, o token ligado pela página com `.bind`) e pelo portal
 * (`/portal/pagamentos/[ulid]`, o ULID do título ligado com `.bind` e o contexto da sessão). Só
 * repassam para `src/server/modules/finance/payment-pages.ts`; os limites, as travas e a policy
 * ficam no caso de uso da cobrança (F4-6). O token nunca volta no retorno.
 */

type State = ActionResult | null;

export async function avisarQuePagueiPeloLink(token: string, _previous: State, formData: FormData) {
  return notifyPaidByLinkAction(token, formData);
}

export async function avisarQuePagueiNoPortal(
  entryUlid: string,
  _previous: State,
  formData: FormData,
) {
  return notifyPaidInPortalAction(entryUlid, formData);
}
