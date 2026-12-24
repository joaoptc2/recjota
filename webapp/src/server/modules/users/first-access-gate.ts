import 'server-only';
import { usersTableState } from './queries';

/**
 * Redirecionamento global para `/primeiro-acesso` enquanto não existe
 * nenhum usuário (AUTH-105, usado pelo `src/proxy.ts`). Depois que o
 * primeiro usuário existe, a tabela nunca volta a ficar vazia pelo sistema,
 * então o resultado fica guardado no processo e nenhuma requisição seguinte
 * consulta o banco. Banco fora do ar → não redireciona (o fluxo fica
 * fechado, AUTH-104) e tenta de novo na próxima requisição.
 */

let usersExist = false;

export async function shouldRedirectToFirstAccess(): Promise<boolean> {
  if (usersExist) {
    return false;
  }
  const state = await usersTableState();
  if (state === 'populated') {
    usersExist = true;
  }
  return state === 'empty';
}

/** Só para testes: esquece o resultado guardado. */
export function resetFirstAccessGate(): void {
  usersExist = false;
}
