import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as mediaRoute } from '@/app/api/midia/[ulid]/[variante]/route';
import { GET as approvalMediaRoute } from '@/app/aprovar/midia/[token]/route';
import { getDb } from '@/server/db/client';
import { approvalLinks, clients, mediaAssets, posts } from '@/server/db/schema';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { approvalVideoUrl } from '@/server/modules/approvals/media';
import { ApprovalStatus } from '@/shared/enums';
import { approvalScenario, linksOf, tokenOf } from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { attachMediaToPost, createMediaAsset } from '../../helpers/factories';
import { setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { newVersionWith, videoPost } from '../../helpers/video-review';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * O vídeo na tela do link mágico e do portal (ESPEC-FASE-5, trilha V: V.4 item 5, V-D10 e V.8):
 * variante `v` da URL assinada do link (o original, com `Range` para o `<video>` do celular), só de
 * vídeo do post do link; e a entrega autenticada do vídeo de uma V antiga ao usuário do cliente.
 * As URLs assinadas valem 2 h a partir de agora, então o teste usa o relógio de verdade.
 */

const storage = setupTemporaryStorage('rj-aprov-video-');
let ipSeq = 0;
const nextIp = () => `203.0.113.${(ipSeq++ % 250) + 1}`;

/** Grava o original da mídia no armazenamento (o vídeo leve que a equipe sobe). */
async function storeOriginal(
  asset: Pick<typeof mediaAssets.$inferSelect, 'id' | 'ulid' | 'clientId'>,
  content: Buffer,
): Promise<void> {
  const localPath = `clients/${asset.clientId}/midia/${asset.ulid}-video.mp4`;
  const absolute = path.join(storage.root(), localPath);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
  await getDb().update(mediaAssets).set({ localPath }).where(eq(mediaAssets.id, asset.id));
}

function bytes(size: number, seed = 7): Buffer {
  return Buffer.from(Array.from({ length: size }, (_, i) => (i * seed) % 251));
}

function fetchSigned(url: string, init: RequestInit = {}) {
  const token = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
  return approvalMediaRoute(new Request(`http://localhost:3000${url}`, init), {
    params: Promise.resolve({ token }),
  });
}

function fetchAuthenticated(ulid: string, variante = 'original') {
  return mediaRoute(new Request(`http://localhost:3000/api/midia/${ulid}/${variante}`), {
    params: Promise.resolve({ ulid, variante }),
  });
}

async function scenario() {
  const s = await approvalScenario();
  if (s.approver === undefined) throw new Error('sem aprovador');
  const { post, video } = await videoPost(s.client.id, s.account.id, { seconds: 20 });
  const content = bytes(4096);
  await storeOriginal(video, content);
  return { ...s, approver: s.approver, post, video, content };
}

describe('vídeo da revisão (variante v do link e entrega ao portal)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('o link entrega o vídeo do post com Range (206), Content-Range e cache privado; sem Range, 200 inteiro', async () => {
    const s = await scenario();
    const now = new Date();
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, now);
    const view = await openMagicLinkPost(tokenOf(sent.links[0]?.url ?? ''), {
      ip: nextIp(),
      now,
    });
    if (view.kind !== 'post') throw new Error(`tela errada: ${view.kind}`);
    const media = view.media[0];
    expect(media).toMatchObject({ ulid: s.video.ulid, durationMs: 20_000 });
    const url = media?.videoUrl ?? '';
    expect(url).toMatch(/^\/aprovar\/midia\//);

    const partial = await fetchSigned(url, { headers: { Range: 'bytes=0-99' } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe('bytes 0-99/4096');
    expect(partial.headers.get('content-type')).toBe('video/mp4');
    expect(partial.headers.get('cache-control')).toBe('private, max-age=600');
    expect(partial.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
    expect(Buffer.from(await partial.arrayBuffer()).equals(s.content.subarray(0, 100))).toBe(true);

    const tail = await fetchSigned(url, { headers: { Range: 'bytes=4000-' } });
    expect(tail.status).toBe(206);
    expect(Buffer.from(await tail.arrayBuffer()).equals(s.content.subarray(4000))).toBe(true);

    const whole = await fetchSigned(url);
    expect(whole.status).toBe(200);
    expect(Buffer.from(await whole.arrayBuffer()).equals(s.content)).toBe(true);
  });

  it('foto com v → 404; mídia fora do post do link → 410; link revogado → 404; post editado depois do envio → 410; token adulterado → 404', async () => {
    const s = await scenario();
    const now = new Date();
    await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, now);
    const [link] = await linksOf(s.post);
    if (link === undefined) throw new Error('sem link');

    const photo = await createMediaAsset({ clientId: s.client.id });
    await storeOriginal(photo, bytes(512));
    await attachMediaToPost(s.post, photo, { position: 1 });
    expect((await fetchSigned(approvalVideoUrl(link.ulid, photo.ulid, now))).status).toBe(404);

    const elsewhere = await createMediaAsset({ clientId: s.client.id, kind: 'video' });
    await storeOriginal(elsewhere, bytes(512));
    expect((await fetchSigned(approvalVideoUrl(link.ulid, elsewhere.ulid, now))).status).toBe(410);

    const good = approvalVideoUrl(link.ulid, s.video.ulid, now);
    expect((await fetchSigned(good)).status).toBe(200);
    const tampered = `${good.slice(0, -3)}${good.endsWith('A') ? 'BBB' : 'AAA'}`;
    expect((await fetchSigned(tampered)).status).toBe(404);

    await getDb()
      .update(posts)
      .set({ currentVersion: sql`${posts.currentVersion} + 1` })
      .where(eq(posts.id, s.post.id));
    expect((await fetchSigned(good)).status).toBe(410);
    await getDb()
      .update(posts)
      .set({ currentVersion: sql`${posts.currentVersion} - 1` })
      .where(eq(posts.id, s.post.id));
    expect((await fetchSigned(good)).status).toBe(200);

    await getDb()
      .update(approvalLinks)
      .set({ revokedAt: now })
      .where(eq(approvalLinks.id, link.id));
    const revoked = await fetchSigned(good);
    expect(revoked.status).toBe(404);
    expect(revoked.headers.get('cache-control')).toBe('no-store');
  });

  it('cliente arquivado → 404 no vídeo do link', async () => {
    const s = await scenario();
    const now = new Date();
    await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, now);
    const [link] = await linksOf(s.post);
    if (link === undefined) throw new Error('sem link');
    await getDb().update(clients).set({ deletedAt: now }).where(eq(clients.id, s.client.id));
    expect((await fetchSigned(approvalVideoUrl(link.ulid, s.video.ulid, now))).status).toBe(404);
  });

  it('depois que a V2 trocou o arquivo, o usuário do cliente ainda abre o vídeo da V1 pelo portal ("Ver vídeo da V1"); vídeo que nunca foi entregue → 404', async () => {
    const s = await scenario();
    const now = new Date();
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, now);
    await decideByMagicLink(
      tokenOf(sent.links[0]?.url ?? ''),
      { postUlid: s.post.ulid, decision: ApprovalStatus.ChangesRequested, note: 'Outro corte' },
      now,
    );
    const v2 = await createMediaAsset({ clientId: s.client.id, kind: 'video' });
    await storeOriginal(v2, bytes(1024, 3));
    await newVersionWith(s.post, [v2]);
    await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, now);

    await signIn(s.approver.id);
    const old = await fetchAuthenticated(s.video.ulid);
    expect(old.status).toBe(200);
    expect(Buffer.from(await old.arrayBuffer()).equals(s.content)).toBe(true);
    expect((await fetchAuthenticated(v2.ulid)).status).toBe(200);

    const loose = await createMediaAsset({ clientId: s.client.id, kind: 'video' });
    await storeOriginal(loose, bytes(256));
    expect((await fetchAuthenticated(loose.ulid)).status).toBe(404);

    // Usuário de outro cliente não alcança o vídeo da V1.
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    if (other.approver === undefined) throw new Error('sem aprovador');
    await signIn(other.approver.id);
    expect([403, 404]).toContain((await fetchAuthenticated(s.video.ulid)).status);
  });
});
