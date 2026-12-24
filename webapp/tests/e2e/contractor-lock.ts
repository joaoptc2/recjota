import { test } from '@playwright/test';
import pg from 'pg';
import { E2E_OWNER_DATABASE_URL } from './run-env';

/**
 * Trava de leitor/escritor do CNPJ da contratada no e2e.
 *
 * A linha única de `commercial_settings` (Configurações › Comercial) é uma só para todos os workers
 * e projetos de uma execução (o banco do e2e é um por porta). O teste "CNPJ em branco salva e avisa"
 * (tests/e2e/comercial-hub.spec.ts) grava o CNPJ em branco por alguns segundos; os testes que enviam
 * orçamento ou contrato (o `seedQuote` e o `ensureValidContractor` de commercial-helpers.ts) precisam
 * do CNPJ válido do começo ao fim. Sem a trava, um envio que pegava a janela parava em "Faltam os
 * dados da contratada (CNPJ)" (o `comercial-orcamento.spec.ts` falhou assim em 2 de 3 rodadas).
 *
 * A trava é um advisory lock de **sessão** do Postgres no banco do e2e, numa conexão própria do
 * teste, com chave própria do e2e (o app não usa esta chave):
 *
 * - quem precisa do CNPJ válido pega a **compartilhada** (`lockContractorCnpjShared`) antes de gravar
 *   ou de usar o CNPJ; vários desses testes rodam juntos;
 * - o teste que tira o CNPJ pega a **exclusiva** (`lockContractorCnpjExclusive`) antes de mexer na
 *   linha e devolve um CNPJ válido antes de soltar.
 *
 * As duas valem **até o fim do teste**: o fixture automático `contractorCnpjLock` de
 * tests/e2e/fixtures.ts solta no encerramento de todo teste (também quando ele falha ou estoura o
 * tempo), e o Postgres solta sozinho se o processo do worker morrer (a conexão cai). Assim o teste do
 * CNPJ em branco nunca roda ao mesmo tempo que um teste que precisa do CNPJ válido, em nenhuma ordem,
 * com qualquer filtro, projeto, `--repeat-each` ou número de workers (e também entre duas execuções
 * contra o mesmo servidor, `E2E_REUSE_SERVER=1`, porque a trava está no banco).
 *
 * O Postgres não deixa a exclusiva passar fome: com ela na fila, um pedido novo de compartilhada
 * espera atrás dela (o conflito com quem espera conta, não só com quem segura). A espera pela trava
 * não come o tempo do teste: quando ela não sai na hora, o tempo do teste cresce o quanto se esperou
 * (com teto, `MAX_WAIT_MS`, e uma mensagem que diz o que fazer se o teto estourar).
 */

const LOCK_KEY = 'e2e:comercial:cnpj-da-contratada';

/** Teto da espera pela trava (o teste mais longo que segura a compartilhada é o do contrato, 3 min). */
const MAX_WAIT_MS = 5 * 60_000;

type LockMode = 'compartilhada' | 'exclusiva';

const LOCK_SQL: Record<LockMode, { attempt: string; wait: string }> = {
  compartilhada: {
    attempt: 'select pg_try_advisory_lock_shared(hashtextextended($1, 0)) as locked',
    wait: 'select pg_advisory_lock_shared(hashtextextended($1, 0))',
  },
  exclusiva: {
    attempt: 'select pg_try_advisory_lock(hashtextextended($1, 0)) as locked',
    wait: 'select pg_advisory_lock(hashtextextended($1, 0))',
  },
};

/** A trava que o teste em andamento neste worker segura (um teste por vez em cada worker). */
let held: { mode: LockMode; client: pg.Client } | null = null;

/** Pega a compartilhada (idempotente no mesmo teste): o CNPJ não fica em branco até o fim do teste. */
export async function lockContractorCnpjShared(): Promise<void> {
  await acquire('compartilhada');
}

/** Pega a exclusiva: nenhum teste que precisa do CNPJ válido roda até o fim deste teste. */
export async function lockContractorCnpjExclusive(): Promise<void> {
  await acquire('exclusiva');
}

/** Solta a trava do teste, se houver (o fixture `contractorCnpjLock` chama no fim de todo teste). */
export async function releaseContractorCnpjLock(): Promise<void> {
  const current = held;
  held = null;
  if (current !== null) {
    // Fechar a conexão solta os advisory locks de sessão dela.
    await current.client.end().catch(() => undefined);
  }
}

async function acquire(mode: LockMode): Promise<void> {
  if (held !== null) {
    if (held.mode === mode) {
      return;
    }
    throw new Error(
      `Este teste já segura a trava ${held.mode} do CNPJ da contratada e pediu a ${mode}. Um teste ou precisa do CNPJ válido (compartilhada) ou tira o CNPJ (exclusiva), nunca os dois (tests/e2e/contractor-lock.ts).`,
    );
  }
  const client = new pg.Client({ connectionString: E2E_OWNER_DATABASE_URL });
  // Conexão parada por minutos: um erro dela (o banco reiniciado) não pode derrubar o worker.
  client.on('error', () => undefined);
  await client.connect();
  try {
    const { rows } = await client.query<{ locked: boolean }>(LOCK_SQL[mode].attempt, [LOCK_KEY]);
    if (rows[0]?.locked !== true) {
      await waitForLock(client, mode);
    }
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
  held = { mode, client };
}

/**
 * Espera a trava na fila do Postgres. O tempo do teste cresce antes (pelo teto) e, com a trava na
 * mão, fica no original mais o que se esperou: quem espera não perde o próprio tempo.
 */
async function waitForLock(client: pg.Client, mode: LockMode): Promise<void> {
  const info = test.info();
  const timeout = info.timeout;
  const started = Date.now();
  if (timeout > 0) {
    info.setTimeout(timeout + MAX_WAIT_MS);
  }
  try {
    await client.query(`set lock_timeout = ${MAX_WAIT_MS}`);
    await client.query(LOCK_SQL[mode].wait, [LOCK_KEY]);
    await client.query('reset lock_timeout');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `A trava ${mode} do CNPJ da contratada não saiu em ${MAX_WAIT_MS / 60_000} min (${reason}). Algum teste segura a trava sem terminar: veja em pg_locks (locktype = 'advisory') quem está com ela no banco do e2e e encerre essa execução.`,
    );
  } finally {
    if (timeout > 0) {
      info.setTimeout(timeout + (Date.now() - started));
    }
  }
}
