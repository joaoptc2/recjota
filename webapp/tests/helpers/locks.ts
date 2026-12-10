import pg from 'pg';

/**
 * Apoio dos testes de corrida que precisam de uma ordem exata entre
 * transações: uma conexão própria (fora do pool da aplicação) segura uma
 * trava enquanto o teste dispara os casos de uso, e `waitForLockWaiters`
 * espera até N conexões do banco do teste estarem paradas numa trava — sem
 * espera fixa, e sem depender de quem chegou primeiro por acaso.
 */

function connectionString(): string {
  const url = process.env.DATABASE_URL;
  if (url === undefined || url === '') {
    throw new Error('DATABASE_URL não definido no teste');
  }
  return url;
}

export interface HeldLock {
  /** Confirma a transação que segura a trava (as que esperavam seguem). */
  release(): Promise<void>;
}

/**
 * Abre uma transação numa conexão própria, roda `statement` (um `SELECT …
 * FOR UPDATE`, um `LOCK TABLE`…) e devolve quem a solta. Uma lista de
 * `[comando, parâmetros]` roda em ordem na mesma transação (travar e já
 * gravar, sem confirmar: o que outra transação faria no meio do caminho).
 */
export async function holdLock(
  statement: string | ReadonlyArray<readonly [string, unknown[]]>,
  params: unknown[] = [],
): Promise<HeldLock> {
  const client = new pg.Client({ connectionString: connectionString() });
  await client.connect();
  await client.query('begin');
  for (const [text, values] of typeof statement === 'string'
    ? [[statement, params] as const]
    : statement) {
    await client.query(text, values);
  }
  let released = false;
  return {
    async release() {
      if (released) {
        return;
      }
      released = true;
      try {
        await client.query('commit');
      } finally {
        await client.end();
      }
    },
  };
}

/** Quantas conexões do banco do teste estão paradas esperando uma trava. */
export async function lockWaiters(): Promise<number> {
  const client = new pg.Client({ connectionString: connectionString() });
  await client.connect();
  try {
    const { rows } = await client.query<{ total: string }>(
      `select count(*) as total from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`,
    );
    return Number(rows[0]?.total ?? 0);
  } finally {
    await client.end();
  }
}

/** Espera (até `timeoutMs`) haver pelo menos `count` conexões paradas numa trava. */
export async function waitForLockWaiters(count: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await lockWaiters()) >= count) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`esperava ${count} conexão(ões) numa trava; ${await lockWaiters()} agora`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Resultado de uma promessa sem lançar: `{ ok: true, value }` ou `{ ok: false, error }`. */
export async function settle<T>(
  promise: Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

/** Código SQLSTATE do erro do Postgres (o Drizzle embrulha o do `pg` em `cause`). */
export function sqlState(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}
