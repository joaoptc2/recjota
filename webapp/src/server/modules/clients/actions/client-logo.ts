import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { prepareLogo } from '../logo-image';
import { deleteLogoFile, logoRelativePath, writeLogoFile } from '../logo-storage';
import { findClientByUlid } from '../queries';
import { CLIENT_MESSAGES } from '../rules';

/**
 * Envia (ou troca) a logo do cliente. `update` no cliente; arquivo validado
 * pelo tipo real e pelo tamanho e regravado como WebP (logo-storage.ts).
 * Ordem: grava o arquivo novo → troca `logo_path` numa transação travada
 * pela linha do cliente → apaga o antigo. Falha no banco apaga o novo.
 * `logo_path` não é auditado (CLIENTES-010).
 */
export async function uploadClientLogo(
  ctx: RequestContext,
  clientUlid: string,
  file: unknown,
): Promise<{ logoPath: string; message: string }> {
  const client = await findClientByUlid(clientUlid);
  assertCan(ctx, clientPolicy, 'update', client);
  const content = await prepareLogo(file);
  const relative = logoRelativePath(client.id);
  try {
    await writeLogoFile(relative, content);
  } catch (error) {
    logger.error({ err: error, client: client.ulid }, 'Falha ao gravar a logo do cliente');
    throw new DomainError(CLIENT_MESSAGES.logoWriteFailed, {
      code: 'logo_write_failed',
      status: 500,
      cause: error,
    });
  }

  let previous: string | null = null;
  try {
    await withTransaction(async (tx) => {
      const [locked] = await tx
        .select({ id: clients.id, logoPath: clients.logoPath })
        .from(clients)
        .where(and(eq(clients.id, client.id), isNull(clients.deletedAt)))
        .for('update')
        .limit(1);
      if (locked === undefined) {
        throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
      }
      previous = locked.logoPath;
      await tx.update(clients).set({ logoPath: relative }).where(eq(clients.id, client.id));
    });
  } catch (error) {
    await deleteLogoFile(relative);
    throw error;
  }
  await deleteLogoFile(previous);
  return { logoPath: relative, message: CLIENT_MESSAGES.logoSaved };
}

/** Remove a logo (`update` no cliente): limpa `logo_path` e apaga o arquivo. */
export async function removeClientLogo(
  ctx: RequestContext,
  clientUlid: string,
): Promise<{ message: string }> {
  const client = await findClientByUlid(clientUlid);
  assertCan(ctx, clientPolicy, 'update', client);
  const previous = await withTransaction(async (tx) => {
    const [locked] = await tx
      .select({ id: clients.id, logoPath: clients.logoPath })
      .from(clients)
      .where(and(eq(clients.id, client.id), isNull(clients.deletedAt)))
      .for('update')
      .limit(1);
    if (locked === undefined) {
      throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
    }
    await tx.update(clients).set({ logoPath: null }).where(eq(clients.id, client.id));
    return locked.logoPath;
  });
  await deleteLogoFile(previous);
  return { message: CLIENT_MESSAGES.logoRemoved };
}
