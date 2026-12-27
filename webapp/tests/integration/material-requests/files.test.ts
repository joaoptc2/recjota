import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as uploadRoute } from '@/app/api/midia/enviar/route';
import { RATE_LIMITS, reserveRateLimit } from '@/server/auth/rate-limit';
import { getDb } from '@/server/db/client';
import { materialRequestItems, mediaAssets, posts } from '@/server/db/schema';
import { removeMaterialFile } from '@/server/modules/material-requests/actions/files';
import { cancelMaterialRequest } from '@/server/modules/material-requests/actions/requests';
import { MaterialItemStatus, RoleName } from '@/shared/enums';
import { MATERIAL_MESSAGES, MATERIAL_UPLOAD_LIMITS } from '@/shared/rules/material-requests';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  createClient,
  createMediaAsset,
  createPost,
  createUser,
} from '../../helpers/factories';
import {
  createImageConsent,
  createMaterialRequest,
  createMaterialRequestItem,
  linkImageConsentMedia,
} from '../../helpers/fase5';
import { holdLock, waitForLockWaiters } from '../../helpers/locks';
import { jpeg, setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-pedidos-arquivos-');

async function upload(clientUlid: string, itemUlid: string, filename = 'foto.jpg') {
  const body = Uint8Array.from(await jpeg(240, 180));
  const response = await uploadRoute(
    new Request(
      `http://localhost:3000/api/midia/enviar?${new URLSearchParams({ cliente: clientUlid, pedido: itemUlid }).toString()}`,
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          origin: 'http://localhost:3000',
          'x-filename': encodeURIComponent(filename),
          'content-type': 'image/jpeg',
        },
        body,
        duplex: 'half',
      } as RequestInit,
    ),
  );
  return {
    response,
    json: (await response.json()) as {
      ok: boolean;
      message: string;
      retryAfterSeconds?: number;
      data?: { ulid: string };
    },
  };
}

async function setup() {
  const client = await createClient();
  const request = await createMaterialRequest({ clientId: client.id, state: 'open' });
  const item = await createMaterialRequestItem({ request });
  const sender = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  return { client, request, item, sender, gestor };
}

async function liveFiles(itemId: number): Promise<number> {
  return (
    await getDb()
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(and(eq(mediaAssets.materialRequestItemId, itemId), isNull(mediaAssets.deletedAt)))
  ).length;
}

describe('pedidos de material: limites do envio', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it(`o ${MATERIAL_UPLOAD_LIMITS.filesPerItem + 1}º arquivo do item é recusado (413) com o próximo passo`, async () => {
    const { client, item, sender } = await setup();
    for (let index = 0; index < MATERIAL_UPLOAD_LIMITS.filesPerItem; index++) {
      await createMediaAsset({ clientId: client.id, materialRequestItemId: item.id });
    }
    await signIn(sender.id);
    const refused = await upload(client.ulid, item.ulid);
    expect(refused.response.status).toBe(413);
    expect(refused.json.message).toBe(MATERIAL_MESSAGES.filesPerItem);
    expect(await liveFiles(item.id)).toBe(MATERIAL_UPLOAD_LIMITS.filesPerItem);
  });

  it(`pedido com ${MATERIAL_UPLOAD_LIMITS.filesPerRequest} arquivos não recebe mais nenhum (413)`, async () => {
    const { client, request, item, sender } = await setup();
    let remaining = MATERIAL_UPLOAD_LIMITS.filesPerRequest;
    while (remaining > 0) {
      const other = await createMediaAsset({ clientId: client.id });
      const holder = await createMaterialRequestItem({ request });
      const batch = Math.min(remaining, MATERIAL_UPLOAD_LIMITS.filesPerItem - 1);
      await getDb()
        .update(mediaAssets)
        .set({ materialRequestItemId: holder.id })
        .where(eq(mediaAssets.id, other.id));
      for (let index = 1; index < batch; index++) {
        await createMediaAsset({ clientId: client.id, materialRequestItemId: holder.id });
      }
      remaining -= batch;
    }
    await signIn(sender.id);
    const refused = await upload(client.ulid, item.ulid);
    expect(refused.response.status).toBe(413);
    expect(refused.json.message).toBe(MATERIAL_MESSAGES.requestFull);
  });

  it('5 GB no pedido: o arquivo que passaria do total é recusado depois de gravado e sai da biblioteca (413)', async () => {
    const { client, request, item, sender } = await setup();
    const holder = await createMaterialRequestItem({ request });
    await createMediaAsset({
      clientId: client.id,
      materialRequestItemId: holder.id,
      sizeBytes: MATERIAL_UPLOAD_LIMITS.bytesPerRequest - 10,
    });
    await signIn(sender.id);
    const refused = await upload(client.ulid, item.ulid);
    expect(refused.response.status).toBe(413);
    expect(refused.json.message).toBe(MATERIAL_MESSAGES.requestFull);
    expect(await liveFiles(item.id)).toBe(0);
    const orphans = await getDb()
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.clientId, client.id),
          isNull(mediaAssets.materialRequestItemId),
          isNull(mediaAssets.deletedAt),
        ),
      );
    expect(orphans).toEqual([]);
  });

  it(`${MATERIAL_UPLOAD_LIMITS.filesPerHour} arquivos por hora por pessoa do portal: o seguinte → 429 com a espera; a agência não entra no teto`, async () => {
    const { client, item, sender, gestor } = await setup();
    for (let index = 0; index < MATERIAL_UPLOAD_LIMITS.filesPerHour; index++) {
      await reserveRateLimit(RATE_LIMITS.materialUpload, `pessoa:${sender.ulid}`);
    }
    await signIn(sender.id);
    const limited = await upload(client.ulid, item.ulid);
    expect(limited.response.status).toBe(429);
    expect(limited.json.message).toMatch(/^Você enviou 50 arquivos na última hora/);
    expect(limited.json.retryAfterSeconds).toBeGreaterThan(0);
    expect(await liveFiles(item.id)).toBe(0);

    resetFakeRequest();
    await signIn(gestor.id);
    const agency = await upload(client.ulid, item.ulid);
    expect(agency.response.status).toBe(200);
  });

  it('a recusa depois de reservar a vez devolve a cota: o envio recusado pelo total do pedido não gasta o teto da hora', async () => {
    const { client, request, item, sender } = await setup();
    for (let index = 0; index < MATERIAL_UPLOAD_LIMITS.filesPerHour - 1; index++) {
      await reserveRateLimit(RATE_LIMITS.materialUpload, `pessoa:${sender.ulid}`);
    }
    const holder = await createMaterialRequestItem({ request });
    const big = await createMediaAsset({
      clientId: client.id,
      materialRequestItemId: holder.id,
      sizeBytes: MATERIAL_UPLOAD_LIMITS.bytesPerRequest - 10,
    });
    await signIn(sender.id);
    const refused = await upload(client.ulid, item.ulid, 'primeira.jpg');
    expect(refused.response.status).toBe(413);

    await getDb()
      .update(mediaAssets)
      .set({ deletedAt: new Date() })
      .where(eq(mediaAssets.id, big.id));
    const accepted = await upload(client.ulid, item.ulid, 'segunda.jpg');
    expect(accepted.response.status).toBe(200);
    const limited = await upload(client.ulid, item.ulid, 'terceira.jpg');
    expect(limited.response.status).toBe(429);
  });
});

describe('pedidos de material: "Remover" arquivo', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  async function sentFile() {
    const s = await setup();
    await signIn(s.sender.id);
    const sent = await upload(s.client.ulid, s.item.ulid);
    expect(sent.response.status).toBe(200);
    return { ...s, mediaUlid: sent.json.data?.ulid ?? '' };
  }

  it('quem enviou remove; o item de foto enviado que fica sem arquivo volta a pendente', async () => {
    const s = await sentFile();
    await getDb()
      .update(materialRequestItems)
      .set({ status: MaterialItemStatus.Sent })
      .where(eq(materialRequestItems.id, s.item.id));
    const removed = await removeMaterialFile(await contextFor(s.sender), {
      mediaUlid: s.mediaUlid,
    });
    expect(removed.itemReopened).toBe(true);
    expect(removed.message).toBe(MATERIAL_MESSAGES.fileRemoved(removed.filename));
    expect(await liveFiles(s.item.id)).toBe(0);
    const [item] = await getDb()
      .select()
      .from(materialRequestItems)
      .where(eq(materialRequestItems.id, s.item.id));
    expect(item?.status).toBe(MaterialItemStatus.Pending);
  });

  it('outra pessoa do cliente não remove o arquivo de quem enviou (403 com o motivo); a agência remove', async () => {
    const s = await sentFile();
    const colleague = await createUser({ role: RoleName.ClientAdmin, clients: [s.client] });
    await expect(
      removeMaterialFile(await contextFor(colleague), { mediaUlid: s.mediaUlid }),
    ).rejects.toMatchObject({ status: 403, message: MATERIAL_MESSAGES.fileNotYours });
    const removed = await removeMaterialFile(await contextFor(s.gestor), {
      mediaUlid: s.mediaUlid,
    });
    expect(removed.itemReopened).toBe(false);
  });

  it('item conferido (aceito) ou pedido cancelado → 409; mídia sem item → 404', async () => {
    const s = await sentFile();
    await getDb()
      .update(materialRequestItems)
      .set({ status: MaterialItemStatus.Accepted })
      .where(eq(materialRequestItems.id, s.item.id));
    await expect(
      removeMaterialFile(await contextFor(s.sender), { mediaUlid: s.mediaUlid }),
    ).rejects.toMatchObject({ status: 409, message: MATERIAL_MESSAGES.removeClosed });

    const other = await sentFile();
    await getDb()
      .update(materialRequestItems)
      .set({ status: MaterialItemStatus.Pending })
      .where(eq(materialRequestItems.id, other.item.id));
    await cancelMaterialRequest(await contextFor(other.gestor), {
      requestUlid: other.request.ulid,
    });
    await expect(
      removeMaterialFile(await contextFor(other.sender), { mediaUlid: other.mediaUlid }),
    ).rejects.toMatchObject({ status: 409, message: MATERIAL_MESSAGES.canceled });

    const loose = await createMediaAsset({
      clientId: other.client.id,
      uploadedBy: other.sender.id,
    });
    await expect(
      removeMaterialFile(await contextFor(other.sender), { mediaUlid: loose.ulid }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('arquivo em uso pela agência (post, termo de imagem) → 409 "Este arquivo já está em uso pela agência."; post excluído não segura', async () => {
    const s = await sentFile();
    const [asset] = await getDb()
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.ulid, s.mediaUlid));
    if (asset === undefined) throw new Error('mídia não gravada');
    const post = await createPost({ clientId: s.client.id });
    await attachMediaToPost(post, asset);
    const ctx = await contextFor(s.sender);
    await expect(removeMaterialFile(ctx, { mediaUlid: s.mediaUlid })).rejects.toMatchObject({
      status: 409,
      message: MATERIAL_MESSAGES.fileInUse,
    });

    await getDb().update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, post.id));
    const consent = await createImageConsent({ clientId: s.client.id });
    await linkImageConsentMedia({ consent, mediaAsset: asset });
    await expect(removeMaterialFile(ctx, { mediaUlid: s.mediaUlid })).rejects.toMatchObject({
      status: 409,
      message: MATERIAL_MESSAGES.fileInUse,
    });
  });

  it('corrida: a agência põe a foto num post enquanto o cliente remove — a remoção espera a trava e recusa (409)', async () => {
    const s = await sentFile();
    const [asset] = await getDb()
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.ulid, s.mediaUlid));
    if (asset === undefined) throw new Error('mídia não gravada');
    const post = await createPost({ clientId: s.client.id });
    // O salvamento do post trava a mídia FOR SHARE e grava o vínculo (G2, B-09), sem confirmar.
    const held = await holdLock([
      ['select id from media_assets where id = $1 for share', [asset.id]],
      [
        'insert into post_media (post_id, media_asset_id, position, created_at, updated_at) values ($1, $2, 0, now(), now())',
        [post.id, asset.id],
      ],
    ]);
    const removal = removeMaterialFile(await contextFor(s.sender), { mediaUlid: s.mediaUlid }).then(
      () => 'removido',
      (error: { status?: number; message?: string }) => error,
    );
    await waitForLockWaiters(1);
    await held.release();
    expect(await removal).toMatchObject({ status: 409, message: MATERIAL_MESSAGES.fileInUse });
    expect(await liveFiles(s.item.id)).toBe(1);
  });

  it('corrida: duas remoções do mesmo arquivo ao mesmo tempo — uma remove, a outra recebe 404', async () => {
    const s = await sentFile();
    const ctx = await contextFor(s.sender);
    const results = await Promise.allSettled([
      removeMaterialFile(ctx, { mediaUlid: s.mediaUlid }),
      removeMaterialFile(ctx, { mediaUlid: s.mediaUlid }),
    ]);
    const ok = results.filter((result) => result.status === 'fulfilled');
    const failed = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.reason).toMatchObject({ status: 404 });
    expect(await liveFiles(s.item.id)).toBe(0);
  });
});
