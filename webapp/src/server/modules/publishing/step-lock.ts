import 'server-only';
import { getPool } from '@/server/db/client';

/**
 * Exclusão mútua entre jobs do motor (lição 9 das Fases B/C: dois workers pegando o mesmo
 * post). A fila tem concorrência 2 e roda em mais de um processo; o mesmo par `{postId,
 * version}` é enfileirado várias vezes de propósito (INSTAGRAM-363: reconsulta, rede de
 * segurança, lotes do carrossel, despachante). O Laravel drenava a fila num processo só e a
 * idempotência dos jobs bastava; aqui dois `publish-container` simultâneos do mesmo post
 * chamariam o `media_publish` duas vezes antes de qualquer um gravar o `external_post_id`.
 *
 * A trava é um advisory lock de **sessão** do Postgres (`pg_try_advisory_lock`) numa conexão
 * própria do pool, pela duração do job: quem não consegue sai sem fazer nada (quem tem a trava
 * está fazendo o trabalho, e o que vier depois é enfileirado por ele ou pela rede de
 * segurança). Processo morto solta a trava sozinho (a sessão cai), sem prazo a adivinhar. Os
 * jobs seguintes (checagem, publicação, próximo lote) só entram na fila depois de a trava ser
 * solta, para não baterem nela.
 *
 * **Sessão perdida = trava perdida** (revisão E3): se o Postgres derruba a conexão da trava no
 * meio do passo (reinício, `pg_terminate_backend`, failover), o Postgres já soltou a trava e
 * outro job pode pegá-la. O ouvinte de `error` desta conexão (além do do pool, em
 * `db/client.ts`, que impede a queda do processo) aborta o `signal` entregue ao passo; o passo
 * confere com `assertHeld()` antes do que depende da exclusão (o `media_publish`) e, perdida a
 * trava, sai com `AdvisoryLockLostError`: o resultado é `{ acquired: false, lost: true }`, sem
 * jobs seguintes (a rede de segurança retoma o post). A conexão quebrada é descartada.
 */

export type TryLockResult<T> =
  | { acquired: true; value: T }
  /** `lost`: a trava foi obtida, mas a sessão caiu e o passo parou em `assertHeld()`. */
  | { acquired: false; lost: boolean };

/** O que o passo recebe enquanto segura a trava. */
export interface HeldLock {
  /** Abortado quando a conexão da trava cai (a trava foi perdida). */
  readonly signal: AbortSignal;
  /** Lança `AdvisoryLockLostError` se a trava foi perdida. */
  assertHeld(): void;
}

export class AdvisoryLockLostError extends Error {
  constructor(key: string) {
    super(`A trava "${key}" foi perdida: a conexão com o Postgres caiu no meio do passo.`);
    this.name = 'AdvisoryLockLostError';
  }
}

/** Chave da trava de um post no motor. */
export function postStepLockKey(postId: number): string {
  return `publishing-post:${postId}`;
}

export async function withTryAdvisoryLock<T>(
  key: string,
  fn: (lock: HeldLock) => Promise<T>,
): Promise<TryLockResult<T>> {
  const client = await getPool().connect();
  const controller = new AbortController();
  let broken: Error | undefined;
  const onError = (error: Error) => {
    broken = error;
    controller.abort(error);
  };
  client.on('error', onError);
  let locked = false;
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      'select pg_try_advisory_lock(hashtextextended($1, 0)) as locked',
      [key],
    );
    locked = rows[0]?.locked === true;
    if (!locked) {
      return { acquired: false, lost: false };
    }
    const lock: HeldLock = {
      signal: controller.signal,
      assertHeld: () => {
        if (controller.signal.aborted) {
          throw new AdvisoryLockLostError(key);
        }
      },
    };
    try {
      return { acquired: true, value: await fn(lock) };
    } catch (error) {
      if (error instanceof AdvisoryLockLostError) {
        return { acquired: false, lost: true };
      }
      throw error;
    }
  } finally {
    client.removeListener('error', onError);
    if (locked && broken === undefined) {
      try {
        await client.query('select pg_advisory_unlock(hashtextextended($1, 0))', [key]);
      } catch (error) {
        // Conexão perdida: a trava some com a sessão; a conexão é descartada.
        broken = error instanceof Error ? error : new Error(String(error));
      }
    }
    client.release(broken);
  }
}
