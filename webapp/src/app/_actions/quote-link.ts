'use server';

import type { ActionResult } from '@/server/lib/action-result';
import {
  type AcceptanceDoneData,
  type CodeSentData,
  confirmQuoteByLink,
  declineQuoteByLink,
  requestQuoteChangeByLink,
  requestQuoteCodeByLink,
  requestUpdatedQuoteByLink,
} from '@/server/modules/commercial/quote-accept-actions';

/**
 * Server Actions do link público do orçamento (`/orcamento/[token]`; ESPEC-FASES-2-4, G.2.5; passo
 * C11a): só repassam para `src/server/modules/commercial/quote-accept-actions.ts`. A página faz o
 * `.bind(null, token)` (como as galerias e o `/aprovar`); o token nunca volta no retorno. Os
 * limites (por IP, por link, do código) e as travas ficam nos casos de uso do C6.
 */

type State<T = undefined> = ActionResult<T> | null;

export async function pedirCodigoDoOrcamento(
  token: string,
  _previous: State<CodeSentData>,
  formData: FormData,
) {
  return requestQuoteCodeByLink(token, formData);
}

export async function confirmarAceiteDoOrcamento(
  token: string,
  _previous: State<AcceptanceDoneData>,
  formData: FormData,
) {
  return confirmQuoteByLink(token, formData);
}

export async function recusarOrcamento(token: string, _previous: State, formData: FormData) {
  return declineQuoteByLink(token, formData);
}

export async function pedirAjusteDoOrcamento(token: string, _previous: State, formData: FormData) {
  return requestQuoteChangeByLink(token, formData);
}

export async function pedirVersaoAtualizada(token: string, _previous: State, formData: FormData) {
  return requestUpdatedQuoteByLink(token, formData);
}
