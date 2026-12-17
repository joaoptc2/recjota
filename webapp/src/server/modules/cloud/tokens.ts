import 'server-only';
import { eq, sql } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import { type Transaction, withTransaction } from '@/server/db/client';
import { cloudConnections } from '@/server/db/schema';
import {
  CloudApiError,
  type CloudStorage,
  type CloudStorageFactory,
  getCloudStorage,
} from '@/server/integrations/cloud';
import { NotFoundError } from '@/server/lib/errors';
import { createLogger, type Logger } from '@/server/lib/logger';
import { maskSecret } from '@/server/lib/secret-mask';
import { readSecretColumn, secretColumn } from '@/server/modules/instagram/tokens';
import { notifyCloudConnectionExpired } from '@/server/modules/notifications/integrations';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { ConnectionStatus } from '@/shared/enums/connection-status';
import { CLOUD_MESSAGES, cloudConnectionLabel, isCloudTokenExpiring } from '@/shared/rules/cloud';
import type { CloudConnectionRow } from './records';

/**
 * Access token válido de uma conexão (`CloudTokenManager`, MIDIA-069 a MIDIA-072, MIDIA-363,
 * MIDIA-372): devolve o guardado se não vence em menos de 5 min; senão renova pelo refresh
 * token.
 *
 * **Uma renovação por vez** (MIDIA-372; no Laravel duas renovações simultâneas chamavam o
 * endpoint em paralelo e a última gravação vencia — com a Microsoft, que troca o refresh token
 * a cada renovação, uma delas ficava com um refresh token já substituído): a renovação trava a
 * linha (`FOR UPDATE`) e relê; quem chega depois espera e, achando o token já renovado, usa-o
 * sem chamar o provedor.
 *
 * **Perda de autorização** (refresh recusado com `invalid_grant` e afins, ou sem refresh
 * token): na mesma transação a conexão vira `expired` com a instrução de reconectar (só se
 * ainda estava "Conectada": UPDATE condicional), auditada, e o aviso "Reconecte a nuvem" é
 * gravado (linha em `notifications`) e enviado depois do commit. Divergência registrada
 * (MIDIA-262, seção 26): no Laravel só a renovação diária avisava, e a conexão que expirava
 * numa importação, no Picker ou na publicação ficava sem aviso e fora da renovação diária.
 * Como a marcação é condicional, cada perda de acesso avisa uma vez. Outras falhas (rede,
 * 5xx, 429) sobem sem mudar a conexão.
 *
 * **Recusa fora da renovação** (`cloudTokenSession`): 401/UNAUTHENTICATED na lista, nos
 * metadados ou no download com o token guardado ainda válido (a Google revoga o acesso na hora)
 * passa pela mesma regra — a renovação forçada confirma; recusada, a conexão vira `expired` com
 * o aviso; aceita, a chamada se repete com o token novo, e uma nova recusa marca a conexão.
 */

export interface CloudTokenDeps {
  storage?: CloudStorageFactory;
  now?: () => Date;
  logger?: Logger;
  /**
   * Prazo absoluto (`Date.now()`) da requisição do usuário que pede o token (a listagem do
   * seletor, o token do Picker). A espera pela trava da conexão (`lock_timeout`) e a chamada
   * de renovação cabem nele, e quem chama usa **o mesmo prazo** na chamada seguinte: um
   * orçamento só por requisição (seção 26). Jobs não passam prazo.
   */
  deadline?: number;
}

/** Abaixo disso, nem espera a trava nem chama o provedor (o mesmo piso do cliente HTTP). */
const MIN_BUDGET_MS = 500;

function storageFor(row: CloudConnectionRow, deps: CloudTokenDeps): CloudStorage {
  const base = (deps.storage ?? ((provider) => getCloudStorage(provider)))(row.provider);
  return deps.deadline === undefined ? base : base.withDeadline(deps.deadline);
}

/** A espera pela trava passou do `lock_timeout` (SQLSTATE 55P03), em qualquer nível da causa. */
function isLockTimeout(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if ((current as { code?: unknown }).code === '55P03') {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** Prazo da requisição quase no fim, ou a espera pela trava passou dele: transitório. */
async function withinBudget<T>(
  connection: CloudConnectionRow,
  deps: CloudTokenDeps,
  run: () => Promise<T>,
): Promise<T> {
  if (deps.deadline !== undefined && deps.deadline - Date.now() < MIN_BUDGET_MS) {
    throw CloudApiError.budgetExhausted(connection.provider);
  }
  try {
    return await run();
  } catch (error) {
    // Outra renovação segurou a linha além do prazo da requisição: transitório, nada mudou.
    if (deps.deadline !== undefined && isLockTimeout(error)) {
      throw CloudApiError.budgetExhausted(connection.provider);
    }
    throw error;
  }
}

/** Access token pronto para usar (renovado se preciso). */
export async function validCloudAccessToken(
  connection: CloudConnectionRow,
  deps: CloudTokenDeps = {},
): Promise<string> {
  const now = (deps.now ?? (() => new Date()))();
  const token = readSecretColumn(connection.accessToken);
  if (token !== null && !isCloudTokenExpiring(connection.tokenExpiresAt, now)) {
    return token;
  }
  return withinBudget(
    connection,
    deps,
    async () => (await refreshCloudConnection(connection.id, deps)).accessToken,
  );
}

/** Chamadas à API com o token de uma conexão (ver `cloudTokenSession`). */
export interface CloudTokenSession {
  call<T>(run: (accessToken: string) => Promise<T>): Promise<T>;
}

/**
 * Sessão de chamadas à API de uma conexão (lista, metadados, download): o token vem de
 * `validCloudAccessToken` (renovado se vence) e fica para as chamadas seguintes da mesma
 * operação. **Autorização recusada fora da renovação** (401/UNAUTHENTICATED com o token ainda
 * dentro da validade; MIDIA-262, MIDIA-395, MIDIA-175): no Laravel a conexão continuava
 * "Conectada" — o seletor dizia "Reconectar", a página do cliente mostrava "Desconectar" e a
 * publicação falhava de vez — até o token vencer. Aqui a renovação forçada confirma (travada
 * como as outras, dentro do mesmo prazo da requisição): recusada → `expired` com o aviso, uma
 * vez (a mesma regra da renovação); aceita → a chamada se repete uma vez com o token novo; a
 * nova recusa marca a conexão (o provedor renova, mas não deixa usar). Outra renovação ou uma
 * reconexão que trocou o token enquanto isso não é desfeita: vale o token novo.
 */
export function cloudTokenSession(
  connection: CloudConnectionRow,
  deps: CloudTokenDeps = {},
): CloudTokenSession {
  let current: string | null = null;
  return {
    async call<T>(run: (accessToken: string) => Promise<T>): Promise<T> {
      current ??= await validCloudAccessToken(connection, deps);
      const rejected = current;
      try {
        return await run(rejected);
      } catch (error) {
        if (!(error instanceof CloudApiError) || !error.isAuthorizationLost()) {
          throw error;
        }
        // Recusada → a renovação marca `expired`, avisa e relança a perda de autorização.
        const renewed = await withinBudget(
          connection,
          deps,
          async () =>
            (
              await refreshCloudConnection(connection.id, {
                ...deps,
                force: true,
                rejectedToken: rejected,
              })
            ).accessToken,
        );
        current = renewed;
        try {
          return await run(renewed);
        } catch (again) {
          if (again instanceof CloudApiError && again.isAuthorizationLost()) {
            await expireAfterRejectedToken(connection, renewed, again, deps);
          }
          throw again;
        }
      }
    },
  };
}

/**
 * O provedor recusou o token recém-renovado: a conexão vira `expired` com o aviso (UPDATE
 * condicional, como na renovação), a menos que o token já tenha sido trocado por outra
 * renovação ou por uma reconexão. Falha ao marcar só vai para o log: quem chamou relança a
 * recusa original.
 */
async function expireAfterRejectedToken(
  connection: CloudConnectionRow,
  rejectedToken: string,
  error: CloudApiError,
  deps: CloudTokenDeps,
): Promise<void> {
  const clock = deps.now ?? (() => new Date());
  const log = deps.logger ?? createLogger({ module: 'cloud', action: 'token' });
  const outbox = new MailOutbox();
  try {
    await withTransaction(async (tx) => {
      if (deps.deadline !== undefined) {
        const waitMs = Math.max(1, Math.floor(deps.deadline - Date.now()));
        await tx.execute(sql`select set_config('lock_timeout', ${`${waitMs}ms`}, true)`);
      }
      const [row] = await tx
        .select()
        .from(cloudConnections)
        .where(eq(cloudConnections.id, connection.id))
        .for('update')
        .limit(1);
      if (row === undefined || readSecretColumn(row.accessToken) !== rejectedToken) {
        return;
      }
      if (await markCloudConnectionExpired(tx, row, error.actionableMessage(), outbox, clock())) {
        log.error(
          {
            provedor: row.provider,
            client_id: row.clientId,
            conta: row.accountEmail,
            erro: error.message,
          },
          'Nuvem: acesso recusado também com o token renovado; conexão marcada como expirada',
        );
      }
    });
  } catch (failure) {
    log.warn(
      { err: failure, provedor: connection.provider, client_id: connection.clientId },
      'Nuvem: não foi possível marcar a conexão como expirada',
    );
    return;
  }
  await outbox.flush();
}

/** Marca a conexão como expirada (só se "Conectada"), audita e grava o aviso. `true` se mudou. */
export async function markCloudConnectionExpired(
  tx: Transaction,
  before: CloudConnectionRow,
  reason: string,
  outbox: MailOutbox,
  now: Date,
): Promise<boolean> {
  if (before.status !== ConnectionStatus.Connected) {
    return false;
  }
  const [after] = await tx
    .update(cloudConnections)
    .set({ status: ConnectionStatus.Expired, lastError: reason, updatedAt: now })
    .where(eq(cloudConnections.id, before.id))
    .returning();
  await auditModelChange(
    { model: 'CloudConnection', event: 'updated', subjectId: before.id, before, after },
    tx,
  );
  await notifyCloudConnectionExpired(tx, outbox, { cloudConnectionId: before.id });
  return true;
}

/**
 * Renova o token da conexão. Com `force`, renova mesmo com o token ainda válido (a renovação
 * diária, que existe para manter vivo o refresh token da Microsoft, MIDIA-211).
 */
export async function refreshCloudConnection(
  connectionId: number,
  deps: CloudTokenDeps & {
    force?: boolean;
    /**
     * O token que o provedor acabou de recusar (`cloudTokenSession`): se, com a linha travada,
     * o guardado já é outro e válido (outra renovação ou uma reconexão chegou antes), usa-o sem
     * chamar o provedor.
     */
    rejectedToken?: string;
  } = {},
): Promise<{ accessToken: string; connection: CloudConnectionRow }> {
  const clock = deps.now ?? (() => new Date());
  const log = deps.logger ?? createLogger({ module: 'cloud', action: 'token' });
  const outbox = new MailOutbox();
  let failure: CloudApiError | null = null;

  const result = await withTransaction(async (tx) => {
    if (deps.deadline !== undefined) {
      // Requisição do usuário: a espera pela trava (outra renovação em curso, com a chamada ao
      // provedor dentro da transação dela) não passa do que resta do orçamento.
      const waitMs = Math.max(1, Math.floor(deps.deadline - Date.now()));
      await tx.execute(sql`select set_config('lock_timeout', ${`${waitMs}ms`}, true)`);
    }
    const [row] = await tx
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connectionId))
      .for('update')
      .limit(1);
    if (row === undefined) {
      throw new NotFoundError(CLOUD_MESSAGES.connectionGone);
    }
    const now = clock();
    if (row.status !== ConnectionStatus.Connected) {
      // Desconectada ou expirada por outra pessoa enquanto esta esperava a trava.
      failure = new CloudApiError(row.lastError ?? CLOUD_MESSAGES.brokenDefault, row.provider, {
        apiCode: 'invalid_grant',
      });
      return null;
    }
    const current = readSecretColumn(row.accessToken);
    const currentValid = current !== null && !isCloudTokenExpiring(row.tokenExpiresAt, now);
    if (currentValid && !deps.force) {
      // Outra renovação terminou enquanto esta esperava a trava.
      return { accessToken: current, connection: row };
    }
    if (currentValid && deps.rejectedToken !== undefined && current !== deps.rejectedToken) {
      // O token recusado já foi trocado (outra renovação ou uma reconexão): vale o novo.
      return { accessToken: current, connection: row };
    }
    const refreshToken = readSecretColumn(row.refreshToken);
    if (refreshToken === null) {
      await markCloudConnectionExpired(
        tx,
        row,
        CLOUD_MESSAGES.noRefreshToken(row.provider),
        outbox,
        now,
      );
      failure = new CloudApiError('Conexão sem refresh token', row.provider, {
        apiCode: 'invalid_grant',
      });
      return null;
    }
    let tokens: Awaited<ReturnType<CloudStorage['refresh']>>;
    try {
      tokens = await storageFor(row, deps).refresh(refreshToken);
    } catch (error) {
      if (!(error instanceof CloudApiError)) {
        throw error;
      }
      failure = error;
      if (error.isAuthorizationLost()) {
        await markCloudConnectionExpired(tx, row, error.actionableMessage(), outbox, now);
        log.error(
          {
            provedor: row.provider,
            client_id: row.clientId,
            conta: row.accountEmail,
            erro: error.message,
          },
          'Nuvem: renovação recusada; conexão marcada como expirada',
        );
      }
      return null;
    }
    const [after] = await tx
      .update(cloudConnections)
      .set({
        accessToken: secretColumn(tokens.accessToken),
        // A Google não devolve outro refresh token; a Microsoft devolve e substitui (MIDIA-232).
        refreshToken:
          tokens.refreshToken === null ? row.refreshToken : secretColumn(tokens.refreshToken),
        tokenExpiresAt: tokens.expiresAt,
        status: ConnectionStatus.Connected,
        lastError: null,
        tokenRefreshedAt: now,
        updatedAt: now,
      })
      .where(eq(cloudConnections.id, row.id))
      .returning();
    if (after === undefined) {
      throw new NotFoundError(CLOUD_MESSAGES.connectionGone);
    }
    await auditModelChange(
      { model: 'CloudConnection', event: 'updated', subjectId: row.id, before: row, after },
      tx,
    );
    log.info(
      {
        provedor: row.provider,
        client_id: row.clientId,
        conta: cloudConnectionLabel(row),
        token: maskSecret(tokens.accessToken),
        expira_em: tokens.expiresAt.toISOString(),
      },
      'Nuvem: token renovado',
    );
    return { accessToken: tokens.accessToken, connection: after };
  });

  await outbox.flush();
  if (failure !== null) {
    throw failure;
  }
  if (result === null) {
    throw new Error('A renovação do token da nuvem terminou sem resultado.');
  }
  return result;
}
