'use server';

import type { ActionResult } from '@/server/lib/action-result';
import {
  type AcceptanceDoneData,
  type CodeSentData,
  confirmQuoteInPortal,
  requestQuoteCodeInPortal,
} from '@/server/modules/commercial/quote-accept-actions';

/**
 * Server Actions do Comercial no portal (`/portal/contratos/**`; ESPEC-FASES-2-4, G.2.7; passo
 * C11a): o aceite do orçamento pelo client_admin, com o código no e-mail da conta. A página liga o
 * ULID do orçamento por `.bind`; o contexto é o da sessão (a policy confere o cliente). A parte de
 * contratos entra no C11b.
 */

type State<T = undefined> = ActionResult<T> | null;

export async function pedirCodigoNoPortal(
  quoteUlid: string,
  _previous: State<CodeSentData>,
  formData: FormData,
) {
  return requestQuoteCodeInPortal(quoteUlid, formData);
}

export async function confirmarAceiteNoPortal(
  quoteUlid: string,
  _previous: State<AcceptanceDoneData>,
  formData: FormData,
) {
  return confirmQuoteInPortal(quoteUlid, formData);
}
