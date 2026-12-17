import 'server-only';
import { and, asc, eq } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { cloudConnections } from '@/server/db/schema';
import { CloudApiError, type CloudStorageFactory } from '@/server/integrations/cloud';
import { createLogger, type Logger } from '@/server/lib/logger';
import { CloudProvider } from '@/shared/enums/cloud-provider';
import { ConnectionStatus } from '@/shared/enums/connection-status';
import { cloudConnectionLabel } from '@/shared/rules/cloud';
import { refreshCloudConnection } from './tokens';

/**
 * Renovação diária das conexões de nuvem (`cloud:refresh-tokens`, MIDIA-210 a MIDIA-212,
 * MIDIA-262): agendamento `renovar-tokens-nuvem` (03:20 UTC) → job `refresh-cloud-tokens`,
 * com o contexto de sistema explícito. Percorre só as conexões "Conectadas" (por id) e força a
 * renovação de cada uma — mantém vivo o refresh token da Microsoft (90 dias sem uso) e
 * descobre cedo o consentimento retirado. Perda de autorização → `expired` + aviso "Reconecte
 * a nuvem" aos gestores, uma vez (a marcação é condicional, em `refreshCloudConnection`);
 * outra falha da API → "adiada". Só `CloudApiError` é tratada: qualquer outra exceção
 * interrompe a passada, como no Laravel.
 */
export interface CloudRefreshSummary {
  refreshed: number;
  expired: number;
  deferred: number;
  /** "{label} ({provedor}): renovado." / "acesso perdido — …" / "adiado — …". */
  lines: string[];
  /** "{r} renovada(s), {e} expirada(s), {a} adiada(s)." */
  summary: string;
}

export async function refreshCloudTokens(
  options: { now?: Date; logger?: Logger; storage?: CloudStorageFactory } = {},
): Promise<CloudRefreshSummary> {
  const now = options.now ?? new Date();
  const log = options.logger ?? createLogger({ job: 'refresh-cloud-tokens' });
  const rows = await getDb()
    .select({
      id: cloudConnections.id,
      provider: cloudConnections.provider,
      accountEmail: cloudConnections.accountEmail,
      accountName: cloudConnections.accountName,
    })
    .from(cloudConnections)
    .where(
      and(
        tenantScope(systemContext(), cloudConnections.clientId),
        eq(cloudConnections.status, ConnectionStatus.Connected),
      ),
    )
    .orderBy(asc(cloudConnections.id));
  let refreshed = 0;
  let expired = 0;
  let deferred = 0;
  const lines: string[] = [];
  for (const row of rows) {
    const name = `${cloudConnectionLabel(row)} (${CloudProvider.label(row.provider)})`;
    try {
      await refreshCloudConnection(row.id, {
        force: true,
        now: () => now,
        logger: log,
        storage: options.storage,
      });
      refreshed += 1;
      lines.push(`${name}: renovado.`);
    } catch (error) {
      if (!(error instanceof CloudApiError)) {
        throw error;
      }
      if (error.isAuthorizationLost()) {
        expired += 1;
        lines.push(`${name}: acesso perdido — ${error.actionableMessage()}`);
      } else {
        deferred += 1;
        lines.push(`${name}: adiado — ${error.actionableMessage()}`);
      }
    }
  }
  const summary = `${refreshed} renovada(s), ${expired} expirada(s), ${deferred} adiada(s).`;
  log.info({ refreshed, expired, deferred, conexoes: lines }, summary);
  return { refreshed, expired, deferred, lines, summary };
}
