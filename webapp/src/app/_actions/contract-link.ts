'use server';

import type { ActionResult } from '@/server/lib/action-result';
import {
  type ContractCodeData,
  type ContractSignedData,
  confirmContractByLink,
  declineContractByLink,
  requestContractCodeByLink,
} from '@/server/modules/commercial/contract-public-screens';

/**
 * Server Actions do link público do contrato (`/contrato/[token]`; ESPEC-FASES-2-4, G.2.6; passo
 * C11b): só repassam para `contract-public-screens.ts`. A página faz o `.bind(null, token)`; o
 * token nunca volta no retorno. Limites (por IP, por link, do CPF e do código) e travas ficam nos
 * casos de uso do C7b.
 */

type State<T = undefined> = ActionResult<T> | null;

export async function pedirCodigoDoContrato(
  token: string,
  _previous: State<ContractCodeData>,
  formData: FormData,
) {
  return requestContractCodeByLink(token, formData);
}

export async function confirmarAssinaturaDoContrato(
  token: string,
  _previous: State<ContractSignedData>,
  formData: FormData,
) {
  return confirmContractByLink(token, formData);
}

export async function recusarContrato(token: string, _previous: State, formData: FormData) {
  return declineContractByLink(token, formData);
}
