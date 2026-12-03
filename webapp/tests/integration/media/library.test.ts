import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { mediaAssets, mediaFolders } from '@/server/db/schema';
import { ForbiddenError, NotFoundError, type ValidationError } from '@/server/lib/errors';
import { deleteMediaAsset, deleteMediaAssets } from '@/server/modules/media/actions/delete-media';
import {
  createMediaFolder,
  deleteMediaFolder,
  renameMediaFolder,
} from '@/server/modules/media/actions/folders';
import { moveMediaAssets } from '@/server/modules/media/actions/move-media';
import { getMediaLibrary, type MediaLibraryPage } from '@/server/modules/media/queries';
import { MediaProcessingStatus, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import {
  attachMediaToPost,
  createClient,
  createMediaAsset,
  createPost,
  createUser,
} from '../../helpers/factories';
import { setupTemporaryStorage } from '../../helpers/media';

const storage = setupTemporaryStorage('rj-biblioteca-');

async function library(
  ctx: Awaited<ReturnType<typeof contextFor>>,
  params: Record<string, string | undefined> = {},
): Promise<MediaLibraryPage> {
  const result = await getMediaLibrary(ctx, params);
  if (result.kind !== 'library') throw new Error('sem cliente');
  return result;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('Esperava uma recusa');
    },
    (error: unknown) => error,
  );
}

/** Mídia com o original e os derivados gravados de verdade. */
async function assetWithFiles(
  attrs: Parameters<typeof createMediaAsset>[0] & { clientId: number },
) {
  const asset = await createMediaAsset(attrs);
  const paths = {
    localPath: `clients/${attrs.clientId}/midia/${asset.ulid}-x.jpg`,
    localThumbPath: `clients/${attrs.clientId}/derivados/${asset.ulid}-thumb.webp`,
    localPreviewPath: `clients/${attrs.clientId}/derivados/${asset.ulid}-preview.webp`,
  };
  for (const relative of Object.values(paths)) {
    await mkdir(path.dirname(path.join(storage.root(), relative)), { recursive: true });
    await writeFile(path.join(storage.root(), relative), 'conteúdo');
  }
  await getDb().update(mediaAssets).set(paths).where(eq(mediaAssets.id, asset.id));
  return { ...asset, ...paths };
}

describe('biblioteca: listagem (getMediaLibrary)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('lista só as mídias do cliente aberto, mais recentes primeiro, sem as excluídas (MIDIA-030, MIDIA-281)', async () => {
    const client = await createClient({ name: 'Acme' });
    const other = await createClient({ name: 'Bonsai' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const base = Date.now() - 100_000;
    for (let i = 0; i < 3; i++) {
      await createMediaAsset({
        clientId: client.id,
        filename: `a-${i}.jpg`,
        createdAt: new Date(base + i * 1000),
      });
    }
    await createMediaAsset({ clientId: client.id, deletedAt: new Date() });
    for (let i = 0; i < 4; i++) {
      await createMediaAsset({ clientId: other.id });
    }

    const page = await library(await contextFor(gestor));

    expect(page.client.name).toBe('Acme');
    expect(page.items.map((item) => item.filename)).toEqual(['a-2.jpg', 'a-1.jpg', 'a-0.jpg']);
    expect(page.totalItems).toBe(3);
    // A grade nunca recebe id inteiro nem caminho do disco.
    expect(Object.keys(page.items[0] ?? {})).not.toContain('id');
    expect(JSON.stringify(page.items)).not.toContain('clients/');
  });

  it('24 por página; página além da última cai na última (MIDIA-030, MIDIA-397)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    for (let i = 0; i < 30; i++) {
      await createMediaAsset({ clientId: client.id });
    }
    const ctx = await contextFor(owner);

    const first = await library(ctx, { cliente: client.ulid });
    expect(first.items).toHaveLength(24);
    expect([first.page, first.totalPages, first.perPage]).toEqual([1, 2, 24]);

    const beyond = await library(ctx, { cliente: client.ulid, pagina: '9' });
    expect(beyond.page).toBe(2);
    expect(beyond.items).toHaveLength(6);
  });

  it('busca por trecho do nome sem diferenciar maiúsculas nem acentos; % e _ são literais (MIDIA-030, MIDIA-251)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    for (const filename of [
      'Promoção de Verão.jpg',
      'promocao-inverno.png',
      'desconto_50%.jpg',
      'outro.jpg',
      'descontox50.jpg',
    ]) {
      await createMediaAsset({ clientId: client.id, filename });
    }
    const ctx = await contextFor(owner);

    const names = async (busca: string) =>
      (await library(ctx, { cliente: client.ulid, busca })).items
        .map((item) => item.filename)
        .sort();

    expect(await names('PROMOÇÃO')).toEqual(['Promoção de Verão.jpg', 'promocao-inverno.png']);
    expect(await names('verao')).toEqual(['Promoção de Verão.jpg']);
    expect(await names('_50%')).toEqual(['desconto_50%.jpg']);
    expect(await names('%')).toEqual(['desconto_50%.jpg']);
    // Byte NUL (o Postgres recusa 0x00 em text) e controles de direção saem da busca,
    // em vez de derrubar a consulta com erro 500.
    expect(await names('prom\u0000oção')).toEqual([
      'Promoção de Verão.jpg',
      'promocao-inverno.png',
    ]);
    expect(await names('ver\u202eao')).toEqual(['Promoção de Verão.jpg']);
    expect((await library(ctx, { cliente: client.ulid, busca: 'ver\u0000' })).filters.search).toBe(
      'ver',
    );
  });

  it('filtro de tipo: imagens, vídeos ou todos (MIDIA-030)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await createMediaAsset({ clientId: client.id, kind: 'video' });
    await createMediaAsset({ clientId: client.id });
    await createMediaAsset({ clientId: client.id, mimeType: 'image/png' });
    const ctx = await contextFor(owner);

    expect((await library(ctx, { cliente: client.ulid, tipo: 'video' })).totalItems).toBe(1);
    expect((await library(ctx, { cliente: client.ulid, tipo: 'imagem' })).totalItems).toBe(2);
    expect((await library(ctx, { cliente: client.ulid, tipo: 'qualquer' })).totalItems).toBe(3);
  });

  it('busca sem resultado numa biblioteca com mídia: o estado vazio é o da busca (MIDIA-341)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await createMediaAsset({ clientId: client.id, filename: 'foto.jpg' });
    const ctx = await contextFor(owner);

    const empty = await library(ctx, { cliente: client.ulid, busca: 'nada-disso' });
    expect(empty.items).toEqual([]);
    expect(empty.libraryHasAssets).toBe(true);

    const blank = await library(ctx, { cliente: (await createClient()).ulid });
    expect(blank.libraryHasAssets).toBe(false);
  });

  it('cliente pelo ?cliente=: padrão o primeiro por nome; alheio 403; inexistente 404; sem cliente → no-client (MIDIA-029, MIDIA-128, MIDIA-273)', async () => {
    const zeta = await createClient({ name: 'Zeta' });
    const alfa = await createClient({ name: 'Álfa' });
    const outsider = await createClient({ name: 'Outro' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [zeta, alfa] });
    const ctx = await contextFor(gestor);

    const page = await library(ctx);
    expect(page.client.name).toBe('Álfa');
    expect(page.clientOptions.map((option) => option.name)).toEqual(['Álfa', 'Zeta']);
    expect((await library(ctx, { cliente: zeta.ulid })).client.name).toBe('Zeta');

    expect(await rejection(getMediaLibrary(ctx, { cliente: outsider.ulid }))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(
      await rejection(getMediaLibrary(ctx, { cliente: '01HZZZZZZZZZZZZZZZZZZZZZZZ' })),
    ).toBeInstanceOf(NotFoundError);
    // Malformado: 404, como o `firstWhere` nulo do Laravel (não abre o primeiro cliente).
    expect(await rejection(getMediaLibrary(ctx, { cliente: 'abc' }))).toBeInstanceOf(NotFoundError);

    const lonely = await createUser({ role: RoleName.Gestor });
    expect(await getMediaLibrary(await contextFor(lonely), {})).toEqual({ kind: 'no-client' });
  });

  it('permissões da tela: criador envia e move mas não exclui nem conecta nuvem; gestor faz tudo (MIDIA-177, MIDIA-254, TELAS-100)', async () => {
    const client = await createClient();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });

    expect((await library(await contextFor(criador))).permissions).toEqual({
      canUpload: true,
      canDelete: false,
      canMove: true,
      canManageFolders: true,
      // Conectar nuvem é `integrations.manage` (owner, admin, gestor): o aviso da Fase C.
      canConnectCloud: false,
    });
    expect((await library(await contextFor(gestor))).permissions).toEqual({
      canUpload: true,
      canDelete: true,
      canMove: true,
      canManageFolders: true,
      canConnectCloud: true,
    });
  });

  it('URLs da grade: miniatura autenticada; "processando" e "sem miniatura" sem URL; vídeo sem quadro sem URL (MIDIA-015, MIDIA-244)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const ready = await createMediaAsset({
      clientId: client.id,
      localThumbPath: 'x-thumb.webp',
      localPreviewPath: 'x-preview.webp',
    });
    const pending = await createMediaAsset({
      clientId: client.id,
      processingStatus: MediaProcessingStatus.Pending,
    });
    const failedVideo = await createMediaAsset({
      clientId: client.id,
      kind: 'video',
      processingStatus: MediaProcessingStatus.Failed,
    });
    const legacyImage = await createMediaAsset({ clientId: client.id });
    // O worker não leu a imagem: a grade mostra "Sem miniatura", não o original inteiro
    // (que provavelmente nem abre) como miniatura.
    const failedImage = await createMediaAsset({
      clientId: client.id,
      processingStatus: MediaProcessingStatus.Failed,
    });

    const items = (await library(await contextFor(owner))).items;
    const byUlid = new Map(items.map((item) => [item.ulid, item]));
    expect(byUlid.get(ready.ulid)).toMatchObject({
      thumbUrl: `/api/midia/${ready.ulid}/miniatura`,
      previewUrl: `/api/midia/${ready.ulid}/preview`,
      sizeLabel: '1,1 MB',
      dimensionsLabel: '1080×1350',
    });
    expect(byUlid.get(pending.ulid)).toMatchObject({ thumbUrl: null, processingStatus: 'pending' });
    expect(byUlid.get(failedVideo.ulid)).toMatchObject({
      thumbUrl: null,
      isVideo: true,
      durationLabel: '0:30',
    });
    expect(byUlid.get(legacyImage.ulid)?.thumbUrl).toBe(`/api/midia/${legacyImage.ulid}/miniatura`);
    expect(byUlid.get(failedImage.ulid)).toMatchObject({
      thumbUrl: null,
      previewUrl: null,
      processingStatus: 'failed',
      isImage: true,
      originalUrl: `/api/midia/${failedImage.ulid}/original`,
    });
  });
});

describe('biblioteca: exclusão (DeleteMediaAsset)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('mídia em uso por post não é excluída e diz quantos posts (MIDIA-036, MIDIA-127, MIDIA-282)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const asset = await createMediaAsset({ clientId: client.id });
    await attachMediaToPost(await createPost({ clientId: client.id }), asset);
    const ctx = await contextFor(gestor);

    const error = await rejection(deleteMediaAsset(ctx, asset.ulid));
    expect((error as Error).message).toBe(
      'Esta mídia está em 1 post. Remova-a deles antes de excluir.',
    );
    await attachMediaToPost(await createPost({ clientId: client.id, state: 'published' }), asset);
    expect(((await rejection(deleteMediaAsset(ctx, asset.ulid))) as Error).message).toBe(
      'Esta mídia está em 2 posts. Remova-a deles antes de excluir.',
    );
    const [row] = await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, asset.id));
    expect(row?.deletedAt).toBeNull();
  });

  it('livre (ou só em post na lixeira): soft delete e apaga original, miniatura e preview (MIDIA-036, MIDIA-252)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const asset = await assetWithFiles({ clientId: client.id, filename: 'banner.jpg' });
    await attachMediaToPost(
      await createPost({ clientId: client.id, deletedAt: new Date() }),
      asset,
    );

    const result = await deleteMediaAsset(await contextFor(gestor), asset.ulid);

    expect(result.message).toBe('banner.jpg foi excluída da biblioteca.');
    const [row] = await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, asset.id));
    expect(row?.deletedAt).toBeInstanceOf(Date);
    for (const relative of [asset.localPath, asset.localThumbPath, asset.localPreviewPath]) {
      expect(existsSync(path.join(storage.root(), relative))).toBe(false);
    }
  });

  it('criador recebe 403; mídia de cliente fora do alcance 403 (não 404); de outro cliente que alcança, fora da biblioteca aberta (MIDIA-035, MIDIA-183, MIDIA-255)', async () => {
    const client = await createClient();
    const other = await createClient();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const both = await createUser({ role: RoleName.Gestor, clients: [client, other] });
    const mine = await createMediaAsset({ clientId: client.id });
    const foreign = await createMediaAsset({ clientId: other.id });

    expect(await rejection(deleteMediaAsset(await contextFor(criador), mine.ulid))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(
      await rejection(deleteMediaAsset(await contextFor(gestor), foreign.ulid)),
    ).toBeInstanceOf(ForbiddenError);

    const result = await deleteMediaAssets(await contextFor(both), {
      clientUlid: client.ulid,
      assetUlids: [foreign.ulid],
    });
    expect(result.deleted).toEqual([]);
    expect(result.message).toBe(
      'Esta mídia não está na biblioteca deste cliente. Atualize a página e tente de novo.',
    );
    expect(
      await rejection(deleteMediaAsset(await contextFor(gestor), '01HZZZZZZZZZZZZZZZZZZZZZZZ')),
    ).toBeInstanceOf(NotFoundError);
  });

  it('em lote: a recusa de uma não impede as outras e o resultado diz por quê', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const free = await createMediaAsset({ clientId: client.id });
    const free2 = await createMediaAsset({ clientId: client.id });
    const busy = await createMediaAsset({ clientId: client.id });
    await attachMediaToPost(await createPost({ clientId: client.id }), busy);

    const result = await deleteMediaAssets(await contextFor(gestor), {
      clientUlid: client.ulid,
      assetUlids: [free.ulid, busy.ulid, free2.ulid],
    });

    expect(result.deleted.sort()).toEqual([free.ulid, free2.ulid].sort());
    expect(result.failures).toEqual([
      { ulid: busy.ulid, message: 'Esta mídia está em 1 post. Remova-a deles antes de excluir.' },
    ]);
    expect(result.message).toBe(
      '2 mídias foram excluídas. 1 não pôde ser excluída: Esta mídia está em 1 post. Remova-a deles antes de excluir.',
    );
    expect(
      (
        (await rejection(
          deleteMediaAssets(await contextFor(gestor), { clientUlid: client.ulid, assetUlids: [] }),
        )) as ValidationError
      ).fieldErrors.assetUlids,
    ).toEqual(['Escolha ao menos uma mídia e tente de novo.']);
  });
});

describe('biblioteca: pastas e mover', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('cria pastas aninhadas; nome único entre irmãs sem diferenciar maiúsculas; renomeia', async () => {
    const client = await createClient();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const ctx = await contextFor(criador);

    const { folder: maio, message } = await createMediaFolder(ctx, {
      clientUlid: client.ulid,
      parentUlid: null,
      name: '  Campanha   de maio ',
    });
    expect(message).toBe('Pasta "Campanha de maio" criada.');
    expect(maio.path).toBe(maio.ulid);
    const { folder: stories } = await createMediaFolder(ctx, {
      clientUlid: client.ulid,
      parentUlid: maio.ulid,
      name: 'Stories',
    });
    expect(stories.path).toBe(`${maio.ulid}/${stories.ulid}`);
    expect(stories.parentId).toBe(maio.id);

    const duplicated = await rejection(
      createMediaFolder(ctx, {
        clientUlid: client.ulid,
        parentUlid: null,
        name: 'CAMPANHA DE MAIO',
      }),
    );
    expect((duplicated as ValidationError).fieldErrors.name).toEqual([
      'Já existe uma pasta com esse nome aqui. Escolha outro nome.',
    ]);
    // Mesmo nome em outra pasta-mãe pode.
    await createMediaFolder(ctx, {
      clientUlid: client.ulid,
      parentUlid: maio.ulid,
      name: 'Campanha de maio',
    });

    const empty = await rejection(
      createMediaFolder(ctx, { clientUlid: client.ulid, parentUlid: null, name: '   ' }),
    );
    expect((empty as ValidationError).fieldErrors.name).toEqual(['Dê um nome à pasta.']);
    const long = await rejection(
      createMediaFolder(ctx, { clientUlid: client.ulid, parentUlid: null, name: 'x'.repeat(81) }),
    );
    expect((long as ValidationError).fieldErrors.name).toEqual([
      'O nome da pasta pode ter no máximo 80 caracteres.',
    ]);

    const renamed = await renameMediaFolder(ctx, stories.ulid, { name: 'Stories da semana' });
    expect(renamed.message).toBe('Pasta renomeada para "Stories da semana".');

    const page = await library(ctx, { pasta: stories.ulid });
    expect(page.breadcrumb.map((item) => item.name)).toEqual([
      'Campanha de maio',
      'Stories da semana',
    ]);
    const root = await library(ctx);
    expect(root.folders.map((item) => item.name)).toEqual(['Campanha de maio']);
    expect(root.folderOptions.map((item) => item.label)).toEqual([
      'Campanha de maio',
      'Campanha de maio / Campanha de maio',
      'Campanha de maio / Stories da semana',
    ]);
  });

  it('move mídias para a pasta e de volta; a pasta filtra a grade', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { folder } = await createMediaFolder(ctx, {
      clientUlid: client.ulid,
      parentUlid: null,
      name: 'Reels',
    });
    const a = await createMediaAsset({ clientId: client.id });
    const b = await createMediaAsset({ clientId: client.id });
    await createMediaAsset({ clientId: client.id });

    const moved = await moveMediaAssets(ctx, {
      clientUlid: client.ulid,
      assetUlids: [a.ulid, b.ulid],
      folderUlid: folder.ulid,
    });
    expect(moved.message).toBe('2 mídias movidas para "Reels".');
    expect(
      (await library(ctx, { pasta: folder.ulid })).items.map((item) => item.ulid).sort(),
    ).toEqual([a.ulid, b.ulid].sort());
    // A raiz ("Todas as mídias") continua mostrando tudo, como no Laravel (MIDIA-030).
    expect((await library(ctx)).totalItems).toBe(3);

    const back = await moveMediaAssets(ctx, {
      clientUlid: client.ulid,
      assetUlids: [a.ulid],
      folderUlid: null,
    });
    expect(back.message).toBe('1 mídia movida para "Sem pasta".');
  });

  it('mover: pasta ou mídia de outro cliente é recusada; client_viewer e cliente fora do alcance 403 (MIDIA-339)', async () => {
    const client = await createClient();
    const other = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    const ownerCtx = await contextFor(owner);
    const { folder: foreignFolder } = await createMediaFolder(ownerCtx, {
      clientUlid: other.ulid,
      parentUlid: null,
      name: 'Outra',
    });
    const mine = await createMediaAsset({ clientId: client.id });
    const foreignAsset = await createMediaAsset({ clientId: other.id });

    expect(
      await rejection(
        moveMediaAssets(ownerCtx, {
          clientUlid: client.ulid,
          assetUlids: [mine.ulid],
          folderUlid: foreignFolder.ulid,
        }),
      ),
    ).toBeInstanceOf(NotFoundError);
    expect(
      await rejection(
        moveMediaAssets(ownerCtx, {
          clientUlid: client.ulid,
          assetUlids: [foreignAsset.ulid],
          folderUlid: null,
        }),
      ),
    ).toBeInstanceOf(NotFoundError);
    expect(
      await rejection(
        moveMediaAssets(await contextFor(gestor), {
          clientUlid: client.ulid,
          assetUlids: [mine.ulid],
          folderUlid: foreignFolder.ulid,
        }),
      ),
    ).toBeInstanceOf(ForbiddenError);
    expect(
      await rejection(
        moveMediaAssets(await contextFor(gestor), {
          clientUlid: other.ulid,
          assetUlids: [foreignAsset.ulid],
          folderUlid: null,
        }),
      ),
    ).toBeInstanceOf(ForbiddenError);
    expect(
      await rejection(
        moveMediaAssets(await contextFor(viewer), {
          clientUlid: client.ulid,
          assetUlids: [mine.ulid],
          folderUlid: null,
        }),
      ),
    ).toBeInstanceOf(ForbiddenError);
    expect(
      await rejection(
        createMediaFolder(await contextFor(viewer), {
          clientUlid: client.ulid,
          parentUlid: null,
          name: 'X',
        }),
      ),
    ).toBeInstanceOf(ForbiddenError);
  });

  it('excluir pasta apaga as subpastas e deixa as mídias na biblioteca, fora de pastas', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const outsider = await createUser({ role: RoleName.Gestor, clients: [await createClient()] });
    const ctx = await contextFor(gestor);
    const { folder: parent } = await createMediaFolder(ctx, {
      clientUlid: client.ulid,
      parentUlid: null,
      name: 'Maio',
    });
    const { folder: child } = await createMediaFolder(ctx, {
      clientUlid: client.ulid,
      parentUlid: parent.ulid,
      name: 'Stories',
    });
    const a = await createMediaAsset({ clientId: client.id, folderId: parent.id });
    const b = await createMediaAsset({ clientId: client.id, folderId: child.id });

    expect(
      await rejection(deleteMediaFolder(await contextFor(outsider), parent.ulid)),
    ).toBeInstanceOf(ForbiddenError);

    const result = await deleteMediaFolder(ctx, parent.ulid);
    expect(result.message).toBe(
      'Pasta "Maio" excluída. 2 mídias continuam na biblioteca, fora de pastas.',
    );
    expect(result).toMatchObject({ clientUlid: client.ulid, parentUlid: null });
    expect(await getDb().select().from(mediaFolders)).toEqual([]);
    const rows = await getDb().select().from(mediaAssets);
    expect(rows.map((row) => [row.ulid, row.folderId, row.deletedAt]).sort()).toEqual(
      [
        [a.ulid, null, null],
        [b.ulid, null, null],
      ].sort(),
    );
  });
});
