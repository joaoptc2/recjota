import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy, mediaAssetPolicy, mediaFolderPolicy } from '@/server/authz/policies';
import { assertCan, can, isAgency } from '@/server/authz/policy';
import { ForbiddenError } from '@/server/lib/errors';

/**
 * Autorização da biblioteca. No Laravel o envio conferia só a permissão
 * global (`create` em MediaAsset = `media.upload`) e confiava que o
 * Livewire não deixava trocar o cliente (MIDIA-339). Aqui o cliente e a
 * pasta chegam do navegador por ULID, então tudo é conferido **no cliente**:
 * `media.upload` (ou `media.delete`) e alcance do cliente, pela policy.
 *
 * As mudanças na biblioteca (enviar, mover, pastas, excluir) são só da
 * equipe da agência: o aprovador do cliente tem `media.upload` na matriz,
 * mas no Laravel a biblioteca só existia no painel (middleware `agency`,
 * MIDIA-184) e o portal não tem biblioteca. Ver a mídia (entrega
 * autenticada) continua valendo para o portal, pela policy.
 */

/** Enviar arquivos para a biblioteca do cliente: `create` (global) + `media.upload` no cliente. */
export function canUploadToClient(ctx: RequestContext, clientId: number): boolean {
  return (
    isAgency(ctx) &&
    can(ctx, mediaAssetPolicy, 'create') &&
    can(ctx, mediaAssetPolicy, 'update', { clientId })
  );
}

/** Mudanças na biblioteca: só a equipe da agência (o portal não tem biblioteca). */
export function assertAgencyLibrary(ctx: RequestContext): void {
  if (!isAgency(ctx)) {
    throw new ForbiddenError();
  }
}

export function assertCanUploadToClient(ctx: RequestContext, client: { id: number }): void {
  assertAgencyLibrary(ctx);
  assertCan(ctx, clientPolicy, 'view', client);
  assertCan(ctx, mediaAssetPolicy, 'create');
  assertCan(ctx, mediaAssetPolicy, 'update', { clientId: client.id });
}

/** Excluir mídia do cliente (`media.delete` no cliente). */
export function canDeleteInClient(ctx: RequestContext, clientId: number): boolean {
  return isAgency(ctx) && can(ctx, mediaAssetPolicy, 'delete', { clientId });
}

/** Mover mídia entre pastas (`update` no asset = `media.upload` no cliente). */
export function canMoveInClient(ctx: RequestContext, clientId: number): boolean {
  return isAgency(ctx) && can(ctx, mediaAssetPolicy, 'update', { clientId });
}

/** Criar, renomear e excluir pastas (MediaFolderPolicy: `media.upload` no cliente). */
export function canManageFoldersInClient(ctx: RequestContext, clientId: number): boolean {
  return (
    isAgency(ctx) &&
    can(ctx, mediaFolderPolicy, 'create') &&
    can(ctx, mediaFolderPolicy, 'update', { clientId })
  );
}

export function assertCanManageFoldersInClient(ctx: RequestContext, client: { id: number }): void {
  assertAgencyLibrary(ctx);
  assertCan(ctx, clientPolicy, 'view', client);
  assertCan(ctx, mediaFolderPolicy, 'create');
  assertCan(ctx, mediaFolderPolicy, 'update', { clientId: client.id });
}
