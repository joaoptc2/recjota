import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  criarPasta,
  excluirMidias,
  excluirPasta,
  moverMidias,
  renomearPasta,
} from '@/app/_actions/media';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { mediaAssets, mediaFolders } from '@/server/db/schema';
import { PostStatus, RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  createClient,
  createMediaAsset,
  createPost,
  createUser,
} from '../../helpers/factories';
import { setupTemporaryStorage } from '../../helpers/media';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh,
}));

setupTemporaryStorage('rj-midia-acoes-');

/**
 * As Server Actions da biblioteca (`src/app/_actions/media.ts`): repassam ao
 * caso de uso com o usuário da sessão, devolvem o `ActionResult` com os
 * textos da tela e só atualizam a tela (`refresh()`) quando algo mudou.
 */

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

function selection(ulids: string[], extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const ulid of ulids) {
    data.append('midias', ulid);
  }
  for (const [key, value] of Object.entries(extra)) {
    data.set(key, value);
  }
  return data;
}

function named(name: string): FormData {
  const data = new FormData();
  data.set('name', name);
  return data;
}

async function deletedAt(id: number): Promise<Date | null> {
  const [row] = await getDb()
    .select({ deletedAt: mediaAssets.deletedAt })
    .from(mediaAssets)
    .where(eq(mediaAssets.id, id));
  return row?.deletedAt ?? null;
}

describe('Server Actions da biblioteca', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    refresh.mockClear();
  });

  it('excluir: livre sai e a tela atualiza; em uso (qualquer status) fica com a mensagem do Laravel, sem atualizar (MIDIA-127, MIDIA-282, MIDIA-398, TELAS-340)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const free = await createMediaAsset({ clientId: client.id, filename: 'livre.jpg' });
    const used = await createMediaAsset({ clientId: client.id, filename: 'usada.jpg' });
    const twice = await createMediaAsset({ clientId: client.id, filename: 'duas.jpg' });
    await attachMediaToPost(await createPost({ clientId: client.id }), used);
    await attachMediaToPost(await createPost({ clientId: client.id }), twice);
    await attachMediaToPost(await createPost({ clientId: client.id }), twice);
    await signIn(gestor.id);

    const ok = await excluirMidias(client.ulid, selection([free.ulid]));
    expect(ok).toEqual({
      ok: true,
      message: 'livre.jpg foi excluída da biblioteca.',
      data: { deleted: [free.ulid] },
    });
    expect(await deletedAt(free.id)).not.toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);

    refresh.mockClear();
    const inUse = await excluirMidias(client.ulid, selection([used.ulid]));
    expect(inUse).toMatchObject({
      ok: false,
      status: 409,
      message: 'Esta mídia está em 1 post. Remova-a deles antes de excluir.',
    });
    const inTwo = await excluirMidias(client.ulid, selection([twice.ulid]));
    expect(inTwo).toMatchObject({
      ok: false,
      message: 'Esta mídia está em 2 posts. Remova-a deles antes de excluir.',
    });
    // Post publicado também conta (qualquer status fora da lixeira, MIDIA-398).
    const published = await createMediaAsset({ clientId: client.id });
    await attachMediaToPost(
      await createPost({ clientId: client.id, status: PostStatus.Published }),
      published,
    );
    expect(await excluirMidias(client.ulid, selection([published.ulid]))).toMatchObject({
      ok: false,
      status: 409,
      message: 'Esta mídia está em 1 post. Remova-a deles antes de excluir.',
    });
    expect(await deletedAt(used.id)).toBeNull();
    expect(await deletedAt(published.id)).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('excluir em lote com recusa parcial: 207, a tela atualiza e o texto diz quantas ficaram e por quê (MIDIA-394)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const free = await createMediaAsset({ clientId: client.id });
    const used = await createMediaAsset({ clientId: client.id });
    await attachMediaToPost(await createPost({ clientId: client.id }), used);
    await signIn(owner.id);

    const result = await excluirMidias(client.ulid, selection([free.ulid, used.ulid]));
    expect(result).toMatchObject({
      ok: false,
      status: 207,
      message:
        '1 mídia foi excluída. 1 não pôde ser excluída: Esta mídia está em 1 post. Remova-a deles antes de excluir.',
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('criador e aprovador do cliente não excluem; seleção vazia diz o que fazer (MIDIA-183, MIDIA-184, MIDIA-254)', async () => {
    const client = await createClient();
    const asset = await createMediaAsset({ clientId: client.id });
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    await signIn(criador.id);
    expect(await excluirMidias(client.ulid, selection([asset.ulid]))).toMatchObject({
      ok: false,
      status: 403,
    });

    const aprovador = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(aprovador.id);
    expect(await excluirMidias(client.ulid, selection([asset.ulid]))).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(await moverMidias(client.ulid, selection([asset.ulid]))).toMatchObject({
      ok: false,
      status: 403,
    });

    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    expect(await excluirMidias(client.ulid, selection([]))).toMatchObject({
      ok: false,
      status: 422,
      message: 'Escolha ao menos uma mídia e tente de novo.',
    });
    expect(await deletedAt(asset.id)).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('pastas: criar, nome repetido no campo, renomear, mover para ela e excluir (MIDIA-037, decisão da Fase B)', async () => {
    const client = await createClient();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const asset = await createMediaAsset({ clientId: client.id });
    await signIn(criador.id);

    const blank = await criarPasta(client.ulid, null, null, named('   '));
    expect(blank).toMatchObject({
      ok: false,
      errors: { name: ['Dê um nome à pasta.'] },
    });
    // Byte NUL (o Postgres recusa 0x00 em text: era erro 500) e controle de direção saem.
    const onlyControl = await criarPasta(client.ulid, null, null, named('\u0000\u202e'));
    expect(onlyControl).toMatchObject({ ok: false, errors: { name: ['Dê um nome à pasta.'] } });
    const withNul = await criarPasta(client.ulid, null, null, named('abc\u0000def\u202egnp'));
    expect(withNul).toMatchObject({ ok: true, message: 'Pasta "abcdefgnp" criada.' });
    const created = await criarPasta(client.ulid, null, null, named('Campanha  de  Natal'));
    expect(created).toMatchObject({ ok: true, message: 'Pasta "Campanha de Natal" criada.' });
    const folderUlid = created.ok ? (created.data?.ulid ?? '') : '';
    const repeated = await criarPasta(client.ulid, null, null, named('campanha de natal'));
    expect(repeated).toMatchObject({
      ok: false,
      errors: { name: ['Já existe uma pasta com esse nome aqui. Escolha outro nome.'] },
      values: { name: 'campanha de natal' },
    });
    expect(await renomearPasta(folderUlid, null, named('Natal 2026'))).toMatchObject({
      ok: true,
      message: 'Pasta renomeada para "Natal 2026".',
    });

    expect(await moverMidias(client.ulid, selection([asset.ulid], { pasta: folderUlid }))).toEqual({
      ok: true,
      message: '1 mídia movida para "Natal 2026".',
    });
    const [moved] = await getDb()
      .select({ folderId: mediaAssets.folderId })
      .from(mediaAssets)
      .where(eq(mediaAssets.id, asset.id));
    expect(moved?.folderId).not.toBeNull();
    // Criar "abcdefgnp", criar, renomear e mover.
    expect(refresh).toHaveBeenCalledTimes(4);

    expect(await excluirPasta(folderUlid)).toMatchObject({
      ok: true,
      message: 'Pasta "Natal 2026" excluída. 1 mídia continua na biblioteca, fora de pastas.',
      data: { clientUlid: client.ulid, parentUlid: null },
    });
    // Só a pasta "abcdefgnp" (criada acima) continua.
    expect(
      (await getDb().select({ name: mediaFolders.name }).from(mediaFolders)).map((f) => f.name),
    ).toEqual(['abcdefgnp']);
  });
});
