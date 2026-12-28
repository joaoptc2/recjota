import 'server-only';
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { clients, cloudConnections, NotificationType, socialAccounts } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { NotFoundError } from '@/server/lib/errors';
import { AppModule, CloudProvider } from '@/shared/enums';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { accountHandle } from '@/shared/rules/posts';
import type { MailOutbox } from './outbox';
import { publishingManagers } from './recipients';
import { insertNotification } from './records';

/**
 * Avisos de integração, prontos para a Fase C chamar
 * (`SocialAccountExpired`, `CloudConnectionExpired`; APROVACAO-171 a
 * APROVACAO-176): a renovação de token recusada por perda de autorização
 * avisa os gestores do cliente (sem gestor, ou com o cliente arquivado, os
 * owners/admins; sem ninguém, nada). A linha em `notifications` vai no `db`
 * recebido; o e-mail, na `outbox` (depois do commit). Cliente arquivado não
 * derruba o aviso (no Laravel o `SocialAccountExpired` quebrava, APROVACAO-321,
 * INSTAGRAM-235): o da conta do Instagram mantém o nome do cliente e o botão
 * leva ao painel; o da nuvem diz "um cliente", como o Laravel.
 */

function absolute(path: string): string {
  return `${getEnv().APP_URL}${path}`;
}

/** "Reconecte o Instagram de {cliente}" (APROVACAO-171 a APROVACAO-173). */
export async function notifySocialAccountExpired(
  db: DbOrTx,
  outbox: MailOutbox,
  input: { socialAccountId: number; reason: string },
): Promise<number> {
  const [account] = await db
    .select({
      id: socialAccounts.id,
      clientId: socialAccounts.clientId,
      platform: socialAccounts.platform,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
      clientName: clients.name,
      clientUlid: clients.ulid,
      clientDeletedAt: clients.deletedAt,
    })
    .from(socialAccounts)
    .innerJoin(clients, eq(clients.id, socialAccounts.clientId))
    .where(eq(socialAccounts.id, input.socialAccountId))
    .limit(1);
  if (account === undefined) {
    throw new NotFoundError(`Conta ${input.socialAccountId} não encontrada para o aviso.`);
  }
  const recipients = await publishingManagers(db, account.clientId, AppModule.Integracoes);
  const handle = accountHandle(account);
  for (const person of recipients) {
    await insertNotification(db, NotificationType.SocialAccountExpired, person.id, {
      tipo: 'conta_social_expirada',
      social_account_id: account.id,
      conta: handle,
      plataforma: account.platform,
      cliente: account.clientName,
      client_ulid: account.clientUlid,
      motivo: input.reason,
    });
    outbox.add(
      'social-account-expired',
      person.email,
      {
        clientName: account.clientName,
        account: handle,
        reason: input.reason,
        // Cliente arquivado não tem mais página: o botão leva ao painel.
        clientUrl: absolute(
          account.clientDeletedAt === null ? CLIENT_ROUTES.show(account.clientUlid) : '/painel',
        ),
      },
      { clientUlid: account.clientUlid },
    );
  }
  return recipients.length;
}

/**
 * "Reconecte o {Google Drive|OneDrive} de {cliente}" (APROVACAO-174 a
 * APROVACAO-176). Sem `last_error`, o motivo padrão do Laravel; sem cliente,
 * "um cliente" e o botão para o painel.
 */
export async function notifyCloudConnectionExpired(
  db: DbOrTx,
  outbox: MailOutbox,
  input: { cloudConnectionId: number },
): Promise<number> {
  const [connection] = await db
    .select({
      id: cloudConnections.id,
      clientId: cloudConnections.clientId,
      provider: cloudConnections.provider,
      accountEmail: cloudConnections.accountEmail,
      accountName: cloudConnections.accountName,
      lastError: cloudConnections.lastError,
    })
    .from(cloudConnections)
    .where(eq(cloudConnections.id, input.cloudConnectionId))
    .limit(1);
  if (connection === undefined) {
    throw new NotFoundError(`Conexão ${input.cloudConnectionId} não encontrada para o aviso.`);
  }
  const [owner] =
    connection.clientId === null
      ? []
      : await db
          .select({ name: clients.name, ulid: clients.ulid, deletedAt: clients.deletedAt })
          .from(clients)
          .where(eq(clients.id, connection.clientId))
          .limit(1);
  // Como o Laravel: cliente arquivado não carrega e vira "um cliente" (APROVACAO-174). O ULID
  // dele vai assim mesmo no job, como marcador da exclusão LGPD (ARQUITETURA §30).
  const client = owner !== undefined && owner.deletedAt === null ? owner : undefined;
  const recipients = await publishingManagers(db, connection.clientId, AppModule.Integracoes);
  const providerLabel = CloudProvider.label(connection.provider);
  // `CloudConnection::label()`: e-mail da conta, senão o nome, senão o provedor (TELAS-378).
  const label = connection.accountEmail ?? connection.accountName ?? providerLabel;
  for (const person of recipients) {
    await insertNotification(db, NotificationType.CloudConnectionExpired, person.id, {
      tipo: 'conexao_nuvem_expirada',
      cloud_connection_id: connection.id,
      provedor: connection.provider,
      conta: label,
      cliente: client?.name ?? null,
      client_ulid: client?.ulid ?? null,
      motivo: connection.lastError,
    });
    outbox.add(
      'cloud-connection-expired',
      person.email,
      {
        providerLabel,
        clientName: client?.name ?? null,
        connectionLabel: label,
        reason: connection.lastError ?? 'O provedor não reconhece mais o acesso desta conexão.',
        url: absolute(client === undefined ? '/painel' : CLIENT_ROUTES.show(client.ulid)),
      },
      { clientUlid: owner?.ulid ?? null },
    );
  }
  return recipients.length;
}
