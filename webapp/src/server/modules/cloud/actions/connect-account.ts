import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { auditModelChange, recordActivity } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import type { Transaction } from '@/server/db/client';
import { cloudConnections, MorphType } from '@/server/db/schema';
import type { CloudProfile, CloudTokens } from '@/server/integrations/cloud';
import type { Logger } from '@/server/lib/logger';
import { maskSecret } from '@/server/lib/secret-mask';
import { newUlid } from '@/server/lib/ulid';
import { secretColumn } from '@/server/modules/instagram/tokens';
import type { CloudProvider } from '@/shared/enums/cloud-provider';
import { ConnectionStatus } from '@/shared/enums/connection-status';
import { cloudConnectionLabel } from '@/shared/rules/cloud';
import type { CloudConnectionRow } from '../records';

/**
 * Grava a conexão já resolvida (`ConnectCloudAccount::persist`, MIDIA-064 a MIDIA-068,
 * MIDIA-363), na transação do callback.
 *
 * Identidade = cliente + provedor + conta no provedor (`account_id`): a mesma conta pode servir
 * a mais de um cliente, cada um com o seu registro e os seus tokens (MIDIA-068). Reconectar a
 * mesma conta atualiza o registro e os arquivos importados continuam ligados a ele (MIDIA-064,
 * MIDIA-260); outra conta cria outro registro (MIDIA-259). Trava por cliente + provedor +
 * conta (`pg_advisory_xact_lock`): dois callbacks ao mesmo tempo se enfileiram em vez de
 * criar duas linhas (no Laravel não havia índice único nem trava).
 *
 * Tokens cifrados; o refresh token novo, ou o anterior quando o provedor não devolve outro
 * (MIDIA-065). Consentimento auditado (`consent`, com o token mascarado em `token_mascarado`:
 * a auditoria descarta qualquer chave `token`, seção 5.2) e as linhas `created`/`updated` das
 * colunas auditáveis (MIDIA-066, MIDIA-363).
 */
export interface PersistCloudInput {
  clientId: number;
  provider: CloudProvider;
  tokens: CloudTokens;
  profile: CloudProfile;
}

export async function persistCloudConnection(
  tx: Transaction,
  ctx: RequestContext,
  input: PersistCloudInput,
  now: Date,
  log: Logger,
): Promise<CloudConnectionRow> {
  const { clientId, provider, tokens, profile } = input;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`cloud-connection:${clientId}:${provider}:${profile.id}`}, 0))`,
  );
  const [existing] = await tx
    .select()
    .from(cloudConnections)
    .where(
      and(
        eq(cloudConnections.clientId, clientId),
        eq(cloudConnections.provider, provider),
        eq(cloudConnections.accountId, profile.id),
      ),
    )
    .for('update')
    .limit(1);

  const userId = ctx.user?.id ?? existing?.userId;
  if (userId === undefined) {
    throw new Error('Conectar a nuvem exige um usuário logado.');
  }
  const values = {
    userId,
    accountEmail: profile.email,
    accountName: profile.name,
    accessToken: secretColumn(tokens.accessToken),
    refreshToken:
      tokens.refreshToken === null
        ? (existing?.refreshToken ?? null)
        : secretColumn(tokens.refreshToken),
    tokenExpiresAt: tokens.expiresAt,
    scopes: [...tokens.scopes],
    status: ConnectionStatus.Connected,
    lastError: null,
    tokenRefreshedAt: now,
    consentGivenAt: now,
    consentGivenBy: ctx.user?.id ?? null,
    updatedAt: now,
  };
  const [connection] =
    existing === undefined
      ? await tx
          .insert(cloudConnections)
          .values({
            ...values,
            ulid: newUlid(),
            clientId,
            provider,
            accountId: profile.id,
            createdAt: now,
          })
          .returning()
      : await tx
          .update(cloudConnections)
          .set(values)
          .where(eq(cloudConnections.id, existing.id))
          .returning();
  if (connection === undefined) {
    throw new Error('A conexão de nuvem não foi gravada.');
  }

  await auditModelChange(
    {
      model: 'CloudConnection',
      event: existing === undefined ? 'created' : 'updated',
      subjectId: connection.id,
      before: existing ?? null,
      after: connection,
      causer: ctx,
    },
    tx,
  );
  const label = cloudConnectionLabel(connection);
  await recordActivity(
    {
      logName: 'CloudConnection',
      description: 'Conexão de nuvem autorizada pelo usuário',
      event: 'consent',
      subject: { type: MorphType.CloudConnection, id: connection.id },
      causerId: ctx.user?.id ?? null,
      properties: {
        provedor: provider,
        conta: label,
        escopos: [...tokens.scopes],
        token_mascarado: maskSecret(tokens.accessToken),
      },
    },
    tx,
  );
  log.info(
    {
      provedor: provider,
      client_id: clientId,
      conta: label,
      token_mascarado: maskSecret(tokens.accessToken),
      refresh_token_presente: values.refreshToken !== null,
    },
    'Nuvem: conta conectada',
  );
  return connection;
}
