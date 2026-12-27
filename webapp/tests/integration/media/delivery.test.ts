import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEAD as mediaHead, GET as mediaRoute } from '@/app/api/midia/[ulid]/[variante]/route';
import { getDb } from '@/server/db/client';
import { clients, mediaAssets } from '@/server/db/schema';
import { signPayload } from '@/server/lib/signed-url';
import { eraseClient } from '@/server/modules/lgpd/erase';
import { publicMediaResponse } from '@/server/modules/media/public-media-response';
import {
  issuePublicMediaUrl,
  MediaBridgeError,
  PUBLIC_MEDIA_PURPOSE,
  publicMediaExpiry,
} from '@/server/modules/media/public-url';
import { ConnectionStatus, MediaSource, RoleName } from '@/shared/enums';
import { resetDb } from '../../helpers/db';
import {
  attachMediaToPost,
  createClient,
  createCloudConnection,
  createMediaAsset,
  createPost,
  createUser,
} from '../../helpers/factories';
import {
  jpeg,
  makeVideo,
  png,
  requireFfmpeg,
  setupTemporaryStorage,
  signIn,
  skipVideoTests,
} from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

const storage = setupTemporaryStorage('rj-entrega-');
const scratch = mkdtempSync(path.join(tmpdir(), 'rj-entrega-src-'));

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

async function put(relative: string, content: Buffer | string): Promise<void> {
  const absolute = path.join(storage.root(), relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

/** Mídia com original (e, se pedido, derivados) gravados no armazenamento. */
async function storedAsset(
  content: Buffer | string,
  attrs: Parameters<typeof createMediaAsset>[0] & { clientId: number },
  derivatives?: { thumb: Buffer; preview: Buffer },
) {
  const asset = await createMediaAsset(attrs);
  const localPath = `clients/${attrs.clientId}/midia/${asset.ulid}-arquivo`;
  await put(localPath, content);
  const update: Partial<typeof mediaAssets.$inferInsert> = { localPath };
  if (derivatives) {
    update.localThumbPath = `clients/${attrs.clientId}/derivados/${asset.ulid}-thumb.webp`;
    update.localPreviewPath = `clients/${attrs.clientId}/derivados/${asset.ulid}-preview.webp`;
    await put(update.localThumbPath, derivatives.thumb);
    await put(update.localPreviewPath, derivatives.preview);
  }
  const [row] = await getDb()
    .update(mediaAssets)
    .set(update)
    .where(eq(mediaAssets.id, asset.id))
    .returning();
  if (row === undefined) throw new Error('mídia sumiu');
  return row;
}

function get(ulid: string, variante: string, init: RequestInit & { query?: string } = {}) {
  const url = `http://localhost:3000/api/midia/${ulid}/${variante}${init.query ?? ''}`;
  const handler = init.method === 'HEAD' ? mediaHead : mediaRoute;
  return handler(new Request(url, init), { params: Promise.resolve({ ulid, variante }) });
}

function fetchPublic(url: string, init: RequestInit = {}) {
  const token = url.slice(url.lastIndexOf('/') + 1);
  const range = new Headers(init.headers).get('range');
  return publicMediaResponse(token, init.method ?? 'GET', range);
}

describe('entrega autenticada /api/midia/<ulid>/<variante>', () => {
  beforeEach(async () => {
    await resetDb();
    resetFakeRequest();
  });

  it('miniatura, preview e original com a policy; cabeçalhos private e nosniff (MIDIA-103 a MIDIA-106)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const original = await jpeg(400, 500);
    const thumb = Buffer.from('miniatura-webp');
    const preview = Buffer.from('preview-webp');
    const asset = await storedAsset(
      original,
      { clientId: client.id, filename: 'Promoção.jpg' },
      { thumb, preview },
    );
    await signIn(gestor.id);

    const t = await get(asset.ulid, 'miniatura');
    expect(t.status).toBe(200);
    expect(t.headers.get('content-type')).toBe('image/webp');
    expect(t.headers.get('cache-control')).toBe('private, no-cache');
    expect(t.headers.get('x-content-type-options')).toBe('nosniff');
    expect(t.headers.get('content-length')).toBe(String(thumb.byteLength));
    expect(Buffer.from(await t.arrayBuffer()).equals(thumb)).toBe(true);

    const p = await get(asset.ulid, 'preview');
    expect(Buffer.from(await p.arrayBuffer()).equals(preview)).toBe(true);

    const o = await get(asset.ulid, 'original');
    expect(o.headers.get('content-type')).toBe('image/jpeg');
    expect(o.headers.get('content-disposition')).toBe(
      'inline; filename="Promocao.jpg"; filename*=UTF-8\'\'Promo%C3%A7%C3%A3o.jpg',
    );
    expect(Buffer.from(await o.arrayBuffer()).equals(original)).toBe(true);

    const download = await get(asset.ulid, 'original', { query: '?baixar=1' });
    expect(download.headers.get('content-disposition')).toMatch(/^attachment; /);

    expect((await get(asset.ulid, 'qualquer')).status).toBe(404);
  });

  it('cache privado com revalidação: no-cache + ETag; a mesma ETag (ou data) → 304 sem corpo; arquivo trocado → 200; depois de sair, a revalidação é 401 e outro cliente 403 (revisão E3)', async () => {
    const client = await createClient();
    const other = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const outsider = await createUser({ role: RoleName.Gestor, clients: [other] });
    const asset = await storedAsset(
      await png(),
      { clientId: client.id },
      { thumb: Buffer.from('miniatura-a'), preview: Buffer.from('preview-a') },
    );
    await signIn(gestor.id);

    const first = await get(asset.ulid, 'miniatura');
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-cache');
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]+"$/);
    const lastModified = first.headers.get('last-modified');
    expect(lastModified).not.toBeNull();
    await first.arrayBuffer();

    const same = await get(asset.ulid, 'miniatura', { headers: { 'if-none-match': etag ?? '' } });
    expect(same.status).toBe(304);
    expect(same.headers.get('etag')).toBe(etag);
    expect(same.headers.get('cache-control')).toBe('private, no-cache');
    expect((await same.arrayBuffer()).byteLength).toBe(0);
    const byDate = await get(asset.ulid, 'miniatura', {
      headers: { 'if-modified-since': lastModified ?? '' },
    });
    expect(byDate.status).toBe(304);
    // Outra variante tem outro arquivo: a ETag da miniatura não vale para ela.
    const preview = await get(asset.ulid, 'preview', { headers: { 'if-none-match': etag ?? '' } });
    expect(preview.status).toBe(200);
    await preview.arrayBuffer();

    // Arquivo trocado (outro tamanho): a ETag velha não vale mais.
    await put(asset.localThumbPath as string, 'miniatura-trocada-maior');
    const changed = await get(asset.ulid, 'miniatura', {
      headers: { 'if-none-match': etag ?? '' },
    });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
    expect(Buffer.from(await changed.arrayBuffer()).toString()).toBe('miniatura-trocada-maior');

    // Saiu: a revalidação do navegador (com a ETag) não passa sem sessão.
    resetFakeRequest();
    const loggedOut = await get(asset.ulid, 'miniatura', {
      headers: { 'if-none-match': etag ?? '' },
    });
    expect(loggedOut.status).toBe(401);
    expect(loggedOut.headers.get('cache-control')).toBe('no-store');
    // Outra pessoa, sem acesso ao cliente, com a ETag: 403, não 304.
    await signIn(outsider.id);
    expect(
      (await get(asset.ulid, 'miniatura', { headers: { 'if-none-match': etag ?? '' } })).status,
    ).toBe(403);
  });

  it('sem sessão 401; mídia de outro cliente 403; inexistente, excluída ou sem arquivo 404 (MIDIA-104, MIDIA-106, MIDIA-280)', async () => {
    const client = await createClient();
    const other = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const foreign = await storedAsset(await png(), { clientId: other.id });
    const deleted = await storedAsset(await png(), { clientId: client.id, deletedAt: new Date() });
    // Factory: local_path aponta para um arquivo que não existe.
    const missing = await createMediaAsset({ clientId: client.id });

    expect((await get(foreign.ulid, 'miniatura')).status).toBe(401);

    await signIn(gestor.id);
    expect((await get(foreign.ulid, 'miniatura')).status).toBe(403);
    expect((await get(foreign.ulid, 'original')).status).toBe(403);
    expect((await get('01HZZZZZZZZZZZZZZZZZZZZZZZ', 'original')).status).toBe(404);
    expect((await get('nao-e-ulid', 'original')).status).toBe(404);
    expect((await get(deleted.ulid, 'original')).status).toBe(404);
    expect((await get(missing.ulid, 'original')).status).toBe(404);
  });

  it('mídia de cliente arquivado → 404 até para o owner (que alcança todos os clientes), antes da policy; cliente excluído de vez → 404 (ARQUITETURA §30)', async () => {
    const client = await createClient();
    const other = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const stranger = await createUser({ role: RoleName.Gestor, clients: [other] });
    const asset = await storedAsset(
      await png(),
      { clientId: client.id },
      {
        thumb: Buffer.from('MINIATURA'),
        preview: Buffer.from('PREVIEW'),
      },
    );
    await signIn(owner.id);
    expect((await get(asset.ulid, 'miniatura')).status).toBe(200);

    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, client.id));
    for (const variante of ['miniatura', 'preview', 'original']) {
      expect((await get(asset.ulid, variante)).status, variante).toBe(404);
    }
    // Quem nem alcança o cliente recebe o mesmo 404 (o arquivado não existe para as telas).
    await signIn(stranger.id);
    expect((await get(asset.ulid, 'original')).status).toBe(404);

    // Desarquivado volta a servir; excluído de vez (LGPD) some com a mídia.
    await getDb().update(clients).set({ deletedAt: null }).where(eq(clients.id, client.id));
    await signIn(owner.id);
    expect((await get(asset.ulid, 'original')).status).toBe(200);
    await eraseClient(client.id, { causerId: owner.id });
    expect((await get(asset.ulid, 'original')).status).toBe(404);
    expect((await get(asset.ulid, 'miniatura')).status).toBe(404);
  });

  it('usuário do portal vê a mídia do próprio cliente; não a de outro (MIDIA-184, MIDIA-369)', async () => {
    // Desde a Fase 5 (P-D6, revisão adversarial), "a mídia do próprio cliente" é a que ele vê por um
    // post ou uma galeria; a solta é 404.
    const client = await createClient();
    const other = await createClient();
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    const own = await storedAsset(await png(), { clientId: client.id });
    const post = await createPost({ clientId: client.id });
    await attachMediaToPost(post, own);
    const loose = await storedAsset(await png(), { clientId: client.id });
    const foreign = await storedAsset(await png(), { clientId: other.id });
    await signIn(viewer.id);

    expect((await get(own.ulid, 'miniatura')).status).toBe(200);
    expect((await get(foreign.ulid, 'miniatura')).status).toBe(403);
    // Revisão adversarial: o usuário do cliente só baixa o que vê pelos módulos (post ou galeria).
    expect((await get(loose.ulid, 'miniatura')).status).toBe(404);
  });

  it('sem derivado: imagem cai no original com o MIME real; vídeo sem quadro de capa → 404 (MIDIA-105, MIDIA-244)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const image = await storedAsset(await png(), { clientId: client.id, mimeType: 'image/png' });
    const photo = await jpeg(400, 500);
    const jpegAsset = await storedAsset(photo, { clientId: client.id, mimeType: 'image/jpeg' });
    const video = await storedAsset(Buffer.alloc(64), { clientId: client.id, kind: 'video' });
    await signIn(owner.id);

    const fallback = await get(image.ulid, 'miniatura');
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get('content-type')).toBe('image/png');
    expect((await get(image.ulid, 'preview')).headers.get('content-type')).toBe('image/png');
    // Divergência intencional do Laravel (que mandava sempre image/webp): o fallback é o
    // próprio original, então vai com o MIME dele. Um JPEG anunciado como WebP seria errado
    // (e com `nosniff` o navegador recusaria a imagem).
    for (const variant of ['miniatura', 'preview'] as const) {
      const response = await get(jpegAsset.ulid, variant);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/jpeg');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(Buffer.from(await response.arrayBuffer()).equals(photo)).toBe(true);
    }
    expect((await get(video.ulid, 'miniatura')).status).toBe(404);
    expect((await get(video.ulid, 'preview')).status).toBe(404);
    expect((await get(video.ulid, 'original')).headers.get('content-type')).toBe('video/mp4');
  });

  // Content-Length conferido aqui no Response do handler; o servidor standalone do Next 16
  // o descarta (ARQUITETURA §17) e o e2e confere o que chega de verdade.
  it('Range: 206 com o pedaço, 416 fora do arquivo, HEAD só cabeçalhos (vídeo no navegador)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const content = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
    const asset = await storedAsset(content, { clientId: client.id, kind: 'video' });
    await signIn(owner.id);

    const partial = await get(asset.ulid, 'original', { headers: { range: 'bytes=100-199' } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe('bytes 100-199/1000');
    expect(partial.headers.get('content-length')).toBe('100');
    expect(partial.headers.get('accept-ranges')).toBe('bytes');
    expect(Buffer.from(await partial.arrayBuffer()).equals(content.subarray(100, 200))).toBe(true);

    const tail = await get(asset.ulid, 'original', { headers: { range: 'bytes=-10' } });
    expect(Buffer.from(await tail.arrayBuffer()).equals(content.subarray(990))).toBe(true);

    const outside = await get(asset.ulid, 'original', { headers: { range: 'bytes=5000-' } });
    expect(outside.status).toBe(416);
    expect(outside.headers.get('content-range')).toBe('bytes */1000');

    const head = await get(asset.ulid, 'original', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('1000');
    expect(await head.text()).toBe('');
  });
});

describe('ponte pública /m/<token> (Meta), sem cópia de arquivo', () => {
  beforeEach(async () => {
    await resetDb();
    resetFakeRequest();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Relógio (só o `Date`) parado num instante fixo: a entrega confere o
   * vencimento do token com o relógio. Sem isto, o token emitido com uma data
   * fixa passava a dar 410 no dia seguinte (o teste quebrava com o calendário).
   */
  function freezeClockAt(instant: Date): void {
    vi.useFakeTimers({ now: instant, toFake: ['Date'] });
  }

  it('PNG chamado .jpg: extensão e Content-Type pelo MIME real; serve o original com noindex (MIDIA-113, MIDIA-293, Adaptações item 1)', async () => {
    const client = await createClient();
    const content = await png(64, 80);
    const asset = await storedAsset(content, {
      clientId: client.id,
      filename: 'na-verdade-png.jpg',
      mimeType: 'image/jpeg',
    });
    const now = new Date('2026-12-03T15:20:00Z');

    const issued = await issuePublicMediaUrl(asset, { now });

    expect(issued.mime).toBe('image/png');
    expect(issued.url).toMatch(/^http:\/\/localhost:3000\/m\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.png$/);
    expect(issued.url).not.toContain('na-verdade-png');
    expect(issued.url).not.toContain(asset.ulid);
    expect(issued.expiresAt.toISOString()).toBe('2026-12-03T22:00:00.000Z');

    freezeClockAt(now);
    const response = await fetchPublic(issued.url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
    expect(response.headers.get('cache-control')).toBe('private, max-age=600');
    expect(response.headers.get('content-disposition')).toContain(`${asset.ulid}.png`);
    expect(Buffer.from(await response.arrayBuffer()).equals(content)).toBe(true);
    // Nenhuma cópia: as colunas da ponte do Laravel continuam vazias.
    const [row] = await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, asset.id));
    expect([row?.publicTempPath, row?.publicTempExpiresAt]).toEqual([null, null]);
  });

  it('JPEG → .jpg; MP4 com nome .bin → .mp4, com Range (MIDIA-294)', async () => {
    const client = await createClient();
    const photo = await storedAsset(await jpeg(64, 80), {
      clientId: client.id,
      filename: 'foto.jpeg',
    });
    expect((await issuePublicMediaUrl(photo)).url).toMatch(/\.jpg$/);

    const mp4 = Buffer.concat([
      Buffer.from('\x00\x00\x00\x20ftypisom\x00\x00\x02\x00isomiso2avc1mp41', 'latin1'),
      Buffer.alloc(64),
    ]);
    const clip = await storedAsset(mp4, {
      clientId: client.id,
      filename: 'clipe.bin',
      kind: 'video',
    });
    const issued = await issuePublicMediaUrl(clip);
    expect(issued.url).toMatch(/\.mp4$/);
    const part = await fetchPublic(issued.url, { headers: { range: 'bytes=0-7' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-type')).toBe('video/mp4');
    expect((await fetchPublic(issued.url, { method: 'HEAD' })).headers.get('content-length')).toBe(
      String(mp4.byteLength),
    );
  });

  it.skipIf(skipVideoTests())('MOV de verdade → .mov e video/quicktime', async () => {
    requireFfmpeg();
    const client = await createClient();
    const mov = await readFile(makeVideo(scratch, { format: 'mov', seconds: 1 }));
    const asset = await storedAsset(mov, {
      clientId: client.id,
      kind: 'video',
      mimeType: 'video/quicktime',
    });
    const issued = await issuePublicMediaUrl(asset);
    expect(issued.url).toMatch(/\.mov$/);
    expect((await fetchPublic(issued.url)).headers.get('content-type')).toBe('video/quicktime');
  });

  it('mesma URL na mesma hora (reexecução do job); depois, outra URL e a anterior continua valendo (MIDIA-296, MIDIA-297)', async () => {
    const client = await createClient();
    const asset = await storedAsset(await png(), { clientId: client.id });
    const at = new Date('2026-12-03T15:05:00Z');

    const first = await issuePublicMediaUrl(asset, { now: at });
    const sameHour = await issuePublicMediaUrl(asset, { now: new Date('2026-12-03T15:59:00Z') });
    const nextHour = await issuePublicMediaUrl(asset, { now: new Date('2026-12-03T16:01:00Z') });

    expect(sameHour.url).toBe(first.url);
    expect(nextHour.url).not.toBe(first.url);
    // Já na hora seguinte, a URL anterior continua valendo (vence 7 h depois da emissão).
    freezeClockAt(new Date('2026-12-03T16:30:00Z'));
    expect((await fetchPublic(first.url)).status).toBe(200);
    expect((await fetchPublic(nextHour.url)).status).toBe(200);
    // Depois do vencimento (início da hora + 7 h), 410.
    freezeClockAt(new Date('2026-12-03T22:00:01Z'));
    expect((await fetchPublic(first.url)).status).toBe(410);
    expect((await fetchPublic(nextHour.url)).status).toBe(200);
    expect(publicMediaExpiry(at).getTime() - at.getTime()).toBeGreaterThanOrEqual(6 * 3600_000);
  });

  it('token vencido → 410; adulterado, de outro propósito, sem extensão, com extensão errada ou mídia excluída → 404', async () => {
    const client = await createClient();
    const asset = await storedAsset(await png(), { clientId: client.id });
    const expired = signPayload(
      { u: asset.ulid, m: 'image/png' },
      { purpose: PUBLIC_MEDIA_PURPOSE, expiresAt: new Date(Date.now() - 1000) },
    );
    expect((await fetchPublic(`http://localhost:3000/m/${expired}.png`)).status).toBe(410);

    const valid = (await issuePublicMediaUrl(asset)).url;
    const tampered = valid
      .replace(/\.png$/, '')
      .slice(0, -2)
      .concat('xx.png');
    expect((await fetchPublic(tampered)).status).toBe(404);
    expect((await fetchPublic(valid.replace(/\.png$/, '.jpg'))).status).toBe(404);
    // A extensão é obrigatória (a URL emitida sempre a leva).
    expect((await fetchPublic(valid.replace(/\.png$/, ''))).status).toBe(404);
    expect((await fetchPublic(valid.replace(/\.png$/, '.png.png'))).status).toBe(404);

    const otherPurpose = signPayload(
      { u: asset.ulid, m: 'image/png' },
      { purpose: 'media', expiresInSeconds: 3600 },
    );
    expect((await fetchPublic(`http://localhost:3000/m/${otherPurpose}.png`)).status).toBe(404);
    expect((await fetchPublic('http://localhost:3000/m/qualquer-coisa')).status).toBe(404);

    await getDb()
      .update(mediaAssets)
      .set({ deletedAt: new Date() })
      .where(eq(mediaAssets.id, asset.id));
    const gone = await fetchPublic(valid);
    expect(gone.status).toBe(404);
    expect(gone.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
  });

  it('cliente arquivado: a URL já emitida para de servir (404) e volta ao desarquivar; cliente excluído de vez: 404 e o arquivo não existe mais (ARQUITETURA §30)', async () => {
    const client = await createClient();
    const content = await png(40, 40);
    const asset = await storedAsset(content, { clientId: client.id });
    const issued = (await issuePublicMediaUrl(asset)).url;
    expect((await fetchPublic(issued)).status).toBe(200);

    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, client.id));
    const archived = await fetchPublic(issued);
    expect(archived.status).toBe(404);
    expect(archived.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');

    await getDb().update(clients).set({ deletedAt: null }).where(eq(clients.id, client.id));
    expect((await fetchPublic(issued)).status).toBe(200);

    await eraseClient(client.id, { causerId: null });
    expect((await fetchPublic(issued)).status).toBe(404);
    await expect(readFile(path.join(storage.root(), asset.localPath ?? ''))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('MIME fora da allowlist da Meta (texto, WebP, GIF) é recusado com a mensagem, antes de emitir a URL (MIDIA-170, MIDIA-247, MIDIA-298)', async () => {
    const client = await createClient();
    const text = await storedAsset('isto é texto puro, não uma imagem\n', {
      clientId: client.id,
      filename: 'texto-renomeado.jpg',
    });

    const error = await issuePublicMediaUrl(text).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MediaBridgeError);
    expect((error as MediaBridgeError).permanent).toBe(true);
    expect((error as Error).message).toBe(
      'O arquivo "texto-renomeado.jpg" é do tipo desconhecido, que o Instagram não aceita. Envie a mídia como image/jpeg, image/png, video/mp4, video/quicktime e substitua o arquivo no post.',
    );

    const { webp, gif } = await import('../../helpers/media');
    for (const [content, mime] of [
      [await webp(), 'image/webp'],
      [await gif(), 'image/gif'],
    ] as const) {
      const asset = await storedAsset(content, { clientId: client.id, mimeType: mime });
      await expect(issuePublicMediaUrl(asset)).rejects.toThrow(
        `é do tipo ${mime}, que o Instagram não aceita`,
      );
    }
  });

  it('original ausente; origem url; nuvem sem conexão ou com conexão quebrada: mensagens acionáveis (MIDIA-107, MIDIA-108, MIDIA-110, MIDIA-171 a MIDIA-174, MIDIA-299, MIDIA-300)', async () => {
    const client = await createClient();
    const missing = await createMediaAsset({
      clientId: client.id,
      localPath: 'clients/x/nao-existe.jpg',
      filename: 'sumiu.jpg',
    });
    await expect(issuePublicMediaUrl(missing)).rejects.toThrow(
      'O arquivo original de "sumiu.jpg" não foi encontrado no servidor. Envie a mídia novamente e substitua o arquivo no post.',
    );

    const external = await createMediaAsset({
      clientId: client.id,
      source: MediaSource.Url,
      filename: 'link.jpg',
    });
    await expect(issuePublicMediaUrl(external)).rejects.toThrow(
      'A mídia "link.jpg" vem de URL externa, origem que ainda não pode ser publicada automaticamente. Envie o arquivo por upload e substitua-o no post.',
    );

    const orphan = await createMediaAsset({
      clientId: client.id,
      source: MediaSource.GoogleDrive,
      filename: 'banner.jpg',
      localPath: null,
      externalFileId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456',
    });
    await expect(issuePublicMediaUrl(orphan)).rejects.toThrow(
      'A mídia "banner.jpg" veio do Google Drive, mas a conexão com essa conta não existe mais. Reconecte a nuvem na página do cliente e importe o arquivo de novo.',
    );

    const owner = await createUser({ role: RoleName.Owner });
    const broken = await createCloudConnection({
      clientId: client.id,
      userId: owner.id,
      state: 'expired',
    });
    const fromBroken = await createMediaAsset({
      clientId: client.id,
      source: MediaSource.GoogleDrive,
      filename: 'vitrine.jpg',
      localPath: null,
      externalFileId: 'abc',
      externalAccountId: broken.id,
    });
    const message = ((await issuePublicMediaUrl(fromBroken).catch((e: unknown) => e)) as Error)
      .message;
    expect(message).toMatch(
      /^A mídia "vitrine\.jpg" está no Google Drive \(.+\), mas essa conexão precisa ser refeita: /,
    );
    expect(message).toContain('Reconectar');
    expect(broken.status).toBe(ConnectionStatus.Expired);
  });
});
