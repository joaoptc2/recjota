import 'server-only';
import { and, count, eq, isNull, sql } from 'drizzle-orm';
import { auditModelChange, recordActivity } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import type { Transaction } from '@/server/db/client';
import { MorphType, posts, socialAccounts } from '@/server/db/schema';
import type { InstagramProfile, InstagramTokens } from '@/server/integrations/instagram/types';
import type { Logger } from '@/server/lib/logger';
import { maskSecret } from '@/server/lib/secret-mask';
import { newUlid } from '@/server/lib/ulid';
import { ConnectionStatus } from '@/shared/enums/connection-status';
import { PostStatus } from '@/shared/enums/post-status';
import { SocialPlatform } from '@/shared/enums/social-platform';
import { accountHandle } from '@/shared/rules/posts';
import { accountRemovedMessage } from '@/shared/rules/publishing';
import { SocialAccountAlreadyLinkedError, type SocialAccountRow } from '../records';
import { secretColumn } from '../tokens';

/**
 * Grava a conexão já resolvida (`ConnectInstagramAccount::persist`, INSTAGRAM-038 a
 * INSTAGRAM-044, INSTAGRAM-365), dentro da transação do callback.
 *
 * Identidade = `platform = instagram` + `external_id` (o `user_id` do `/me`), buscada sem
 * escopo de tenant e incluindo as desconectadas (soft delete), com trava por conta
 * (`pg_advisory_xact_lock`): dois callbacks da mesma conta ao mesmo tempo (dois clientes,
 * duas abas) se enfileiram em vez de um cair na chave única.
 *
 * - Conta ativa em **outro** cliente → `SocialAccountAlreadyLinkedError` (nada gravado).
 * - Conta **desconectada** em outro cliente → passa para este (o "Desconectar" é o que libera
 *   a conta, INSTAGRAM-383; no Laravel não havia como desconectar e a desconectada continuava
 *   presa ao outro cliente, INSTAGRAM-039). Os posts do cliente antigo continuam apontando
 *   para ela e o motor (passo C2) recusa publicar com conta de outro cliente (INSTAGRAM-060).
 * - Mesma conta neste cliente → atualiza o registro (os posts continuam ligados) e restaura a
 *   desconectada.
 *
 * Auditoria na ordem do Laravel (`restore()` e depois `save()`): conta desconectada que volta
 * grava `restored` (todas as colunas auditáveis, com os valores de antes da reconexão), depois
 * `updated` (só o que mudou) e o `consent` (CLIENTES-068).
 *
 * O token gravado é o **longo**, cifrado. Consentimento LGPD na auditoria (evento `consent`)
 * com o token mascarado em `token_mascarado` (a auditoria descarta qualquer chave chamada
 * `token`, mesmo mascarada: seção 5.2).
 *
 * Conta desconectada que volta: conta os posts **deste cliente** que falharam porque ela estava
 * desconectada (falha com `accountRemovedMessage` do @ que ela tinha), para a tela dizer quantos
 * precisam de "Publicar de novo" e onde estão (revisão E3). Nada volta à fila sozinho: o
 * "Desconectar" não pausa (seção 24).
 */

export interface ConnectAccountInput {
  clientId: number;
  profile: InstagramProfile;
  tokens: InstagramTokens;
  scopes: readonly string[];
  /** Validade quando a API não informa (agora + 60 dias). */
  defaultExpiry: Date;
}

export interface PersistedInstagramConnection {
  account: SocialAccountRow;
  /** Posts deste cliente que falharam porque a conta estava desconectada (0 se não estava). */
  failedWhileDisconnected: number;
}

export async function persistInstagramConnection(
  tx: Transaction,
  ctx: RequestContext,
  input: ConnectAccountInput,
  now: Date,
  log: Logger,
): Promise<PersistedInstagramConnection> {
  const externalId = input.profile.igUserId;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`social-account:instagram:${externalId}`}, 0))`,
  );
  const [existing] = await tx
    .select()
    .from(socialAccounts)
    .where(
      and(
        eq(socialAccounts.platform, SocialPlatform.Instagram),
        eq(socialAccounts.externalId, externalId),
      ),
    )
    .for('update')
    .limit(1);

  if (
    existing !== undefined &&
    existing.clientId !== input.clientId &&
    existing.deletedAt === null
  ) {
    log.warn(
      {
        conta: accountHandle(existing),
        client_id_atual: existing.clientId,
        client_id_pedido: input.clientId,
      },
      'Instagram: conta já vinculada a outro cliente',
    );
    throw new SocialAccountAlreadyLinkedError(accountHandle(existing));
  }

  const values = {
    clientId: input.clientId,
    username: input.profile.username,
    displayName: input.profile.name ?? input.profile.username,
    avatarUrl: input.profile.profilePictureUrl,
    accountType: input.profile.accountType,
    accessToken: secretColumn(input.tokens.accessToken),
    tokenExpiresAt: input.tokens.expiresAt ?? input.defaultExpiry,
    scopes: [...input.scopes],
    connectionStatus: ConnectionStatus.Connected,
    lastError: null,
    tokenRefreshedAt: now,
    consentGivenAt: now,
    consentGivenBy: ctx.user?.id ?? null,
    deletedAt: null,
    updatedAt: now,
  };

  let account: SocialAccountRow | undefined;
  if (existing === undefined) {
    [account] = await tx
      .insert(socialAccounts)
      .values({
        ...values,
        ulid: newUlid(),
        platform: SocialPlatform.Instagram,
        externalId,
        createdAt: now,
      })
      .returning();
  } else {
    [account] = await tx
      .update(socialAccounts)
      .set(values)
      .where(eq(socialAccounts.id, existing.id))
      .returning();
  }
  if (account === undefined) {
    throw new Error('A conta do Instagram não foi gravada.');
  }

  let failedWhileDisconnected = 0;
  if (existing !== undefined && existing.deletedAt !== null) {
    const [failed] = await tx
      .select({ total: count() })
      .from(posts)
      .where(
        and(
          eq(posts.socialAccountId, existing.id),
          eq(posts.clientId, input.clientId),
          eq(posts.status, PostStatus.Failed),
          eq(posts.lastError, accountRemovedMessage(accountHandle(existing))),
          isNull(posts.deletedAt),
        ),
      );
    failedWhileDisconnected = failed?.total ?? 0;
    await auditModelChange(
      {
        model: 'SocialAccount',
        event: 'restored',
        subjectId: existing.id,
        after: existing,
        causer: ctx,
      },
      tx,
    );
  }
  await auditModelChange(
    {
      model: 'SocialAccount',
      event: existing === undefined ? 'created' : 'updated',
      subjectId: account.id,
      before: existing ?? null,
      after: account,
      causer: ctx,
    },
    tx,
  );

  const handle = accountHandle(account);
  // Consentimento LGPD: quem autorizou, quando, com quais escopos (CLIENTES-070).
  await recordActivity(
    {
      logName: 'SocialAccount',
      description: 'Conexão autorizada pelo usuário',
      event: 'consent',
      subject: { type: MorphType.SocialAccount, id: account.id },
      causerId: ctx.user?.id ?? null,
      properties: {
        plataforma: SocialPlatform.Instagram,
        conta: handle,
        escopos: [...input.scopes],
        token_mascarado: maskSecret(input.tokens.accessToken),
      },
    },
    tx,
  );

  log.info(
    {
      client_id: account.clientId,
      conta: handle,
      token_mascarado: maskSecret(input.tokens.accessToken),
      expira_em: account.tokenExpiresAt?.toISOString() ?? null,
    },
    'Instagram: conta conectada',
  );
  return { account, failedWhileDisconnected };
}
