import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure } from '@/server/lib/action-result';
import type { CloudImportStatus, CloudListing } from '@/shared/cloud-view';
import { disconnectCloudAccount } from './actions/disconnect-account';
import { listCloudFolder } from './browse';
import { cloudImportStatuses, requestCloudImport } from './import';

/**
 * Funções prontas para as Server Actions da nuvem (`src/app/_actions/cloud.ts`): contexto da
 * sessão, caso de uso e o retorno no formato `ActionResult`. Os ULIDs e ids chegam do
 * navegador e são conferidos a cada chamada (policy + cliente da conexão).
 */

export async function disconnectCloudAction(connectionUlid: unknown): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await disconnectCloudAccount(ctx, { connectionUlid });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

export async function listCloudFolderAction(
  input: unknown,
): Promise<ActionResult<{ listing: CloudListing }>> {
  try {
    const ctx = await getRequestContext();
    return { ok: true, data: { listing: await listCloudFolder(ctx, input) } };
  } catch (error) {
    return actionFailure(error);
  }
}

export async function importCloudFilesAction(
  input: unknown,
): Promise<ActionResult<{ statuses: CloudImportStatus[] }>> {
  try {
    const ctx = await getRequestContext();
    return { ok: true, data: await requestCloudImport(ctx, input) };
  } catch (error) {
    return actionFailure(error);
  }
}

export async function cloudImportStatusAction(
  input: unknown,
): Promise<ActionResult<{ statuses: CloudImportStatus[] }>> {
  try {
    const ctx = await getRequestContext();
    return { ok: true, data: { statuses: await cloudImportStatuses(ctx, input) } };
  } catch (error) {
    return actionFailure(error);
  }
}
