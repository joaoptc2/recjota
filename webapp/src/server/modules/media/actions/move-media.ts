import 'server-only';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy, mediaAssetPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { mediaAssets, mediaFolders } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { mediaSelectionSchema } from '@/shared/schemas/media';
import { findFolderInClient, findMediaAssetsByUlids } from '../queries';
import { assertAgencyLibrary } from '../access';
import { MEDIA_MESSAGES } from '../rules';

/**
 * Move mídias para uma pasta do mesmo cliente (ou para fora de pastas, com
 * `folderUlid` nulo). Não existe no Laravel: lá as pastas só existiam no
 * modelo, sem tela (MIDIA-037); decisão em docs/ARQUITETURA.md ("Fase B —
 * mídia"). Cada mídia exige `update` (MediaAssetPolicy: `media.upload` no
 * cliente) e precisa ser do cliente aberto; a pasta também (MIDIA-339).
 */
export async function moveMediaAssets(
  ctx: RequestContext,
  input: { clientUlid: string; assetUlids: unknown; folderUlid: string | null },
): Promise<{ moved: number; message: string }> {
  assertAgencyLibrary(ctx);
  const client = await findClientByUlid(input.clientUlid);
  assertCan(ctx, clientPolicy, 'view', client);
  const { assetUlids } = parseInput(mediaSelectionSchema, { assetUlids: input.assetUlids });
  const wanted = [...new Set(assetUlids)];

  const folder =
    input.folderUlid === null || input.folderUlid === ''
      ? null
      : await findFolderInClient(ctx, client.id, input.folderUlid);

  const assets = await findMediaAssetsByUlids(wanted);
  if (assets.length !== wanted.length) {
    throw new NotFoundError(MEDIA_MESSAGES.assetNotFound);
  }
  for (const asset of assets) {
    assertCan(ctx, mediaAssetPolicy, 'update', asset);
    if (asset.clientId !== client.id) {
      throw new NotFoundError(MEDIA_MESSAGES.assetNotInLibrary);
    }
  }

  const moved = await withTransaction(async (tx) => {
    if (folder !== null) {
      const [stillThere] = await tx
        .select({ id: mediaFolders.id })
        .from(mediaFolders)
        .where(eq(mediaFolders.id, folder.id))
        .for('share')
        .limit(1);
      if (stillThere === undefined) {
        throw new NotFoundError(MEDIA_MESSAGES.folderNotFound);
      }
    }
    const rows = await tx
      .update(mediaAssets)
      .set({ folderId: folder?.id ?? null })
      .where(
        and(
          inArray(
            mediaAssets.id,
            assets.map((asset) => asset.id),
          ),
          eq(mediaAssets.clientId, client.id),
          isNull(mediaAssets.deletedAt),
        ),
      )
      .returning({ id: mediaAssets.id });
    return rows.length;
  });

  return { moved, message: MEDIA_MESSAGES.moved(moved, folder?.name ?? null) };
}
