import 'server-only';
import { and, count, eq, isNull, like, ne, or, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { mediaFolderPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import { clients, mediaAssets, mediaFolders } from '@/server/db/schema';
import { NotFoundError, ValidationError } from '@/server/lib/errors';
import { newUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { CLIENT_MESSAGES } from '@/server/modules/clients/rules';
import { mediaFolderNameSchema } from '@/shared/schemas/media';
import { assertAgencyLibrary, assertCanManageFoldersInClient } from '../access';
import { findFolderInClient, findMediaFolderByUlid, type MediaFolderRow } from '../queries';
import { MEDIA_MESSAGES } from '../rules';

/**
 * Pastas da biblioteca. O Laravel tem a tabela `media_folders` e a
 * MediaFolderPolicy, mas nenhuma tela (MIDIA-037, MIDIA-393): no webapp elas
 * ganham uso (criar, renomear, excluir, navegar e mover mídias), decisão em
 * docs/ARQUITETURA.md ("Fase B — mídia"). Regras:
 *
 * - criar exige `create` (global) e `media.upload` no cliente; renomear e
 *   excluir, `update`/`delete` na pasta (MediaFolderPolicy, MIDIA-180);
 * - pastas aninhadas (`parent_id`); `path` guarda a cadeia de ULIDs desde a
 *   raiz (`<ulid-raiz>/.../<ulid>`): estável quando o nome muda e serve para
 *   achar as subpastas;
 * - nome de 1 a 80 caracteres, único entre as pastas irmãs sem diferenciar
 *   maiúsculas (conferido com uma trava por cliente + pasta-mãe);
 * - excluir apaga a pasta e as subpastas (cascade do banco) e as mídias
 *   delas continuam na biblioteca, fora de pastas (`folder_id` set null).
 *
 * Pastas não são auditadas (como as mídias, MIDIA-344).
 */

async function lockSiblings(tx: Transaction, clientId: number, parentId: number | null) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`media-folder:${clientId}:${parentId ?? 0}`}, 0))`,
  );
}

async function assertNameFree(
  tx: Transaction,
  folder: { clientId: number; parentId: number | null; name: string; exceptId?: number },
): Promise<void> {
  const conditions = [
    eq(mediaFolders.clientId, folder.clientId),
    folder.parentId === null
      ? isNull(mediaFolders.parentId)
      : eq(mediaFolders.parentId, folder.parentId),
    sql`lower(${mediaFolders.name} collate "und-x-icu") = lower(${folder.name} collate "und-x-icu")`,
  ];
  if (folder.exceptId !== undefined) {
    conditions.push(ne(mediaFolders.id, folder.exceptId));
  }
  const [taken] = await tx
    .select({ id: mediaFolders.id })
    .from(mediaFolders)
    .where(and(...conditions))
    .limit(1);
  if (taken !== undefined) {
    throw ValidationError.field('name', MEDIA_MESSAGES.folderNameTaken);
  }
}

/**
 * Pasta de cliente arquivado não muda (renomear e excluir): a mesma resposta
 * de "Nova pasta" nesse cliente (404 de cliente não encontrado). A policy
 * de owner/admin alcança qualquer cliente; o gestor já não alcança o
 * arquivado (o contexto o tira) e recebe 403 antes daqui.
 */
async function assertFolderClientActive(tx: Transaction, folder: MediaFolderRow): Promise<void> {
  const [client] = await tx
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, folder.clientId), isNull(clients.deletedAt)))
    .for('share')
    .limit(1);
  if (client === undefined) {
    throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
  }
}

/** "Nova pasta" (dentro da pasta aberta, ou na raiz). */
export async function createMediaFolder(
  ctx: RequestContext,
  input: { clientUlid: string; parentUlid: string | null; name: unknown },
): Promise<{ folder: MediaFolderRow; message: string }> {
  const client = await findClientByUlid(input.clientUlid);
  assertCanManageFoldersInClient(ctx, client);
  const { name } = parseInput(mediaFolderNameSchema, { name: input.name });
  const parent =
    input.parentUlid === null || input.parentUlid === ''
      ? null
      : await findFolderInClient(ctx, client.id, input.parentUlid);

  const folder = await withTransaction(async (tx) => {
    await lockSiblings(tx, client.id, parent?.id ?? null);
    if (parent !== null) {
      const [stillThere] = await tx
        .select({ id: mediaFolders.id })
        .from(mediaFolders)
        .where(eq(mediaFolders.id, parent.id))
        .for('share')
        .limit(1);
      if (stillThere === undefined) {
        throw new NotFoundError(MEDIA_MESSAGES.folderNotFound);
      }
    }
    await assertNameFree(tx, { clientId: client.id, parentId: parent?.id ?? null, name });
    const ulid = newUlid();
    const [created] = await tx
      .insert(mediaFolders)
      .values({
        ulid,
        clientId: client.id,
        parentId: parent?.id ?? null,
        name,
        path: parent === null ? ulid : `${parent.path}/${ulid}`,
      })
      .returning();
    if (created === undefined) {
      throw new Error('Não foi possível gravar a pasta.');
    }
    return created;
  });
  return { folder, message: MEDIA_MESSAGES.folderCreated(folder.name) };
}

/** "Renomear pasta". */
export async function renameMediaFolder(
  ctx: RequestContext,
  folderUlid: string,
  input: { name: unknown },
): Promise<{ folder: MediaFolderRow; message: string }> {
  assertAgencyLibrary(ctx);
  const folder = await findMediaFolderByUlid(folderUlid);
  assertCan(ctx, mediaFolderPolicy, 'update', folder);
  const { name } = parseInput(mediaFolderNameSchema, { name: input.name });

  const updated = await withTransaction(async (tx) => {
    await assertFolderClientActive(tx, folder);
    await lockSiblings(tx, folder.clientId, folder.parentId);
    await assertNameFree(tx, {
      clientId: folder.clientId,
      parentId: folder.parentId,
      name,
      exceptId: folder.id,
    });
    const [row] = await tx
      .update(mediaFolders)
      .set({ name })
      .where(eq(mediaFolders.id, folder.id))
      .returning();
    if (row === undefined) {
      throw new NotFoundError(MEDIA_MESSAGES.folderNotFound);
    }
    return row;
  });
  return { folder: updated, message: MEDIA_MESSAGES.folderRenamed(updated.name) };
}

/** "Excluir pasta": as mídias dela e das subpastas ficam na biblioteca, fora de pastas. */
export async function deleteMediaFolder(
  ctx: RequestContext,
  folderUlid: string,
): Promise<{ parentUlid: string | null; clientUlid: string; message: string }> {
  assertAgencyLibrary(ctx);
  const folder = await findMediaFolderByUlid(folderUlid);
  assertCan(ctx, mediaFolderPolicy, 'delete', folder);

  const result = await withTransaction(async (tx) => {
    await assertFolderClientActive(tx, folder);
    const [locked] = await tx
      .select()
      .from(mediaFolders)
      .where(eq(mediaFolders.id, folder.id))
      .for('update')
      .limit(1);
    if (locked === undefined) {
      throw new NotFoundError(MEDIA_MESSAGES.folderNotFound);
    }
    const subtree = or(eq(mediaFolders.id, locked.id), like(mediaFolders.path, `${locked.path}/%`));
    const [{ assets } = { assets: 0 }] = await tx
      .select({ assets: count() })
      .from(mediaAssets)
      .innerJoin(mediaFolders, eq(mediaFolders.id, mediaAssets.folderId))
      .where(
        and(subtree, isNull(mediaAssets.deletedAt), eq(mediaFolders.clientId, locked.clientId)),
      );
    let parentUlid: string | null = null;
    if (locked.parentId !== null) {
      const [parent] = await tx
        .select({ ulid: mediaFolders.ulid })
        .from(mediaFolders)
        .where(eq(mediaFolders.id, locked.parentId))
        .limit(1);
      parentUlid = parent?.ulid ?? null;
    }
    await tx.delete(mediaFolders).where(eq(mediaFolders.id, locked.id));
    return { assets, parentUlid, name: locked.name };
  });

  const [client] = await getDb()
    .select({ ulid: clients.ulid })
    .from(clients)
    .where(eq(clients.id, folder.clientId))
    .limit(1);
  return {
    parentUlid: result.parentUlid,
    clientUlid: client?.ulid ?? '',
    message: MEDIA_MESSAGES.folderDeleted(result.name, result.assets),
  };
}
