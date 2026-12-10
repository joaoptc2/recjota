import { join } from 'node:path';

/**
 * Porta, banco e prefixo do Redis de uma execução do e2e — usados pelo
 * `playwright.config.ts` (servidor) e pelos specs que precisam preparar um
 * estado que a tela não produz sozinha (ex.: uma mídia excluída da biblioteca
 * por outra pessoa enquanto o composer está aberto). A porta 3100 mantém os
 * nomes de sempre; outra porta (`E2E_PORT=3200`) muda banco e prefixo, para
 * execuções simultâneas não apagarem os dados uma da outra.
 */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);

export const E2E_RUN_NAME = E2E_PORT === 3100 ? 'recjota_e2e' : `recjota_${E2E_PORT}_e2e`;

export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? `postgres://postgres@127.0.0.1:54329/${E2E_RUN_NAME}`;

/**
 * Pasta de arquivos (logos e mídias enviadas) própria de cada porta, fora do
 * build: caminho absoluto, porque o servidor standalone roda de outra pasta (a
 * cópia fora do projeto). O scripts/e2e-db.ts a esvazia no início de cada
 * execução. Os specs que preparam uma mídia direto no banco gravam o arquivo
 * aqui.
 */
export const E2E_STORAGE_PATH = join(process.cwd(), '.tmp', `e2e-storage-${E2E_PORT}`);

/**
 * Porta do servidor falso das APIs externas (scripts/e2e-fake-apis.mjs): a do app + 1000. O
 * servidor do Next e o worker do e2e falam com ele por `INTEGRATIONS_FAKE_BASE_URL`
 * (ARQUITETURA, seção 24).
 */
export const E2E_FAKE_APIS_PORT = Number(process.env.E2E_FAKE_APIS_PORT ?? E2E_PORT + 1000);
