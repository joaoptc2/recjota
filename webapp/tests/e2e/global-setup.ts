import { e2eDiskProblem, freeBytesAt } from './disk-guard';
import { E2E_MIN_FREE_BYTES, E2E_STORAGE_PATH } from './run-env';

/**
 * Roda uma vez antes do primeiro teste (o Playwright sobe os webServers antes disto): com o disco
 * do STORAGE_PATH do e2e abaixo do mínimo, para a suíte aqui, com a mensagem de quanto liberar e
 * onde, em vez de deixar os specs quebrarem no meio por falta de espaço.
 */
export default async function globalSetup(): Promise<void> {
  const problem = e2eDiskProblem({
    path: E2E_STORAGE_PATH,
    freeBytes: await freeBytesAt(E2E_STORAGE_PATH),
    minFreeBytes: E2E_MIN_FREE_BYTES,
  });
  if (problem !== null) {
    throw new Error(problem);
  }
}
