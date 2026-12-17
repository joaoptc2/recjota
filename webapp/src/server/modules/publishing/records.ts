import 'server-only';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import type { DbOrTx } from '@/server/db/client';
import { clients, mediaAssets, postMedia, posts, socialAccounts } from '@/server/db/schema';
import type { PublisherAccount } from '@/server/integrations/instagram/publisher';
import { readSecretColumn } from '@/server/modules/instagram/tokens';
import type { MediaAssetRow } from '@/server/modules/media/queries';
import { ConnectionStatus } from '@/shared/enums/connection-status';
import { accountHandle } from '@/shared/rules/posts';
import {
  accountRemovedMessage,
  disconnectedAccountMessage,
  PUBLISHING_MESSAGES,
} from '@/shared/rules/publishing';

/**
 * Leituras do motor (`LoadsPublishingPost`, INSTAGRAM-057): job não tem usuário, então o
 * escopo de tenant é o de sistema, **explícito** (INSTAGRAM-171), em toda leitura de tabela com
 * `client_id` (nenhuma consulta solta, como em `media/jobs.ts`, B2-A3). O post excluído (soft
 * delete) não carrega — o job não faz nada; a conta social excluída ("Desconectar") carrega,
 * para a falha dizer que ela foi desconectada (com o @) em vez de "sem conta vinculada"
 * (INSTAGRAM-229; revisão E3).
 */

export type EnginePostRow = typeof posts.$inferSelect;
export type EngineAccountRow = typeof socialAccounts.$inferSelect;

export interface EngineClient {
  id: number;
  name: string;
  timezone: string | null;
  deletedAt: Date | null;
}

/** Post do job (sem os excluídos), lido sem o escopo do usuário. */
export async function loadEnginePost(db: DbOrTx, postId: number): Promise<EnginePostRow | null> {
  const [post] = await db
    .select()
    .from(posts)
    .where(
      and(
        tenantScope(systemContext(), posts.clientId),
        eq(posts.id, postId),
        isNull(posts.deletedAt),
      ),
    )
    .limit(1);
  return post ?? null;
}

/** Post travado para gravar (na transação), com os excluídos (quem chama confere). */
export async function lockEnginePost(db: DbOrTx, postId: number): Promise<EnginePostRow | null> {
  const [post] = await db
    .select()
    .from(posts)
    .where(and(tenantScope(systemContext(), posts.clientId), eq(posts.id, postId)))
    .for('update')
    .limit(1);
  return post ?? null;
}

export async function loadEngineClient(db: DbOrTx, clientId: number): Promise<EngineClient> {
  const [client] = await db
    .select({
      id: clients.id,
      name: clients.name,
      timezone: clients.timezone,
      deletedAt: clients.deletedAt,
    })
    .from(clients)
    .where(and(tenantScope(systemContext(), clients.id), eq(clients.id, clientId)))
    .limit(1);
  if (client === undefined) {
    throw new Error(`Cliente ${clientId} do post não encontrado.`);
  }
  return client;
}

/**
 * Conta do post, **inclusive a desconectada** (soft delete do "Desconectar"), ou `null` sem
 * conta. Quem publica confere `accountProblem` antes: a desconectada nunca publica.
 */
export async function loadEngineAccount(
  db: DbOrTx,
  socialAccountId: number | null,
): Promise<EngineAccountRow | null> {
  if (socialAccountId === null) {
    return null;
  }
  const [account] = await db
    .select()
    .from(socialAccounts)
    .where(
      and(
        tenantScope(systemContext(), socialAccounts.clientId),
        eq(socialAccounts.id, socialAccountId),
      ),
    )
    .limit(1);
  return account ?? null;
}

/**
 * Conta inválida para publicar (INSTAGRAM-060, INSTAGRAM-147): sem conta, conta desconectada
 * pelo "Desconectar" (soft delete: mensagem própria com o @, que a reconexão conta), conta de
 * outro cliente (a desconectada pode ter passado para outro cliente) ou conta que precisa
 * reconectar (`connection_status` ≠ `connected`). Devolve a mensagem, ou `null` com a conta em
 * ordem.
 */
export function accountProblem(
  post: Pick<EnginePostRow, 'clientId'>,
  account: EngineAccountRow | null,
): string | null {
  if (account === null) {
    return PUBLISHING_MESSAGES.noAccount;
  }
  if (account.deletedAt !== null) {
    return accountRemovedMessage(accountHandle(account));
  }
  if (account.clientId !== post.clientId) {
    return PUBLISHING_MESSAGES.accountOfOtherClient;
  }
  if (account.connectionStatus !== ConnectionStatus.Connected) {
    return disconnectedAccountMessage(accountHandle(account));
  }
  return null;
}

/** O que o publisher recebe: id externo, token decifrado (só em memória) e o @. */
export function publisherAccountOf(account: EngineAccountRow): PublisherAccount {
  return {
    externalId: account.externalId,
    accessToken: readSecretColumn(account.accessToken),
    handle: accountHandle(account),
  };
}

export interface EngineMediaItem {
  item: typeof postMedia.$inferSelect;
  /** `null` quando a mídia foi excluída da biblioteca. */
  asset: MediaAssetRow | null;
}

/** Mídias do post na ordem (`position`, depois `id`), com a mídia excluída como `null`. */
export async function loadEngineMedia(db: DbOrTx, postId: number): Promise<EngineMediaItem[]> {
  const rows = await db
    .select({ item: postMedia, asset: mediaAssets })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(and(tenantScope(systemContext(), mediaAssets.clientId), eq(postMedia.postId, postId)))
    .orderBy(asc(postMedia.position), asc(postMedia.id));
  return rows.map((row) => ({
    item: row.item,
    asset: row.asset.deletedAt === null ? row.asset : null,
  }));
}

/** Mídia (mesmo excluída) de um item, para a mensagem do arquivo que sumiu. */
export async function loadAssetEvenDeleted(
  db: DbOrTx,
  assetId: number,
): Promise<MediaAssetRow | null> {
  const [asset] = await db
    .select()
    .from(mediaAssets)
    .where(and(tenantScope(systemContext(), mediaAssets.clientId), eq(mediaAssets.id, assetId)))
    .limit(1);
  return asset ?? null;
}
