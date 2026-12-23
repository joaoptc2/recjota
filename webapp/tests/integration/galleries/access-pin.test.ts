import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as visitorMediaRoute } from '@/app/galeria/s/[pessoa]/midia/[item]/[variante]/route';
import { getDb } from '@/server/db/client';
import { galleries, galleryEvents, galleryReviewers } from '@/server/db/schema';
import { encryptSecret } from '@/server/lib/crypto';
import { ForbiddenError, RateLimitedError, ValidationError } from '@/server/lib/errors';
import {
  enterGallery,
  GALLERY_COOKIE_PATH,
  resolveGalleryLink,
  verifyGallerySession,
} from '@/server/modules/galleries/access';
import { setSelected } from '@/server/modules/galleries/actions/selection';
import { enterGalleryAction } from '@/server/modules/galleries/link-actions';
import { getStorage } from '@/server/storage';
import { GalleryEventKind } from '@/shared/enums';
import { visitorCookieName } from '@/shared/galleries-view';
import { GALLERY_LIMITS } from '@/shared/rules/galleries';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  type GalleryRow,
} from '../../helpers/factories';
import { jpeg, setupTemporaryStorage } from '../../helpers/media';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-galeria-pin-');

const PIN = '482913';
const MINUTE = 60 * 1000;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

function meta(ip = '198.51.100.7') {
  return { ip, userAgent: 'Mozilla/5.0 (iPhone) vitest' };
}

async function galleryWithPin(): Promise<GalleryRow> {
  return createGallery({ state: 'published', pinEncrypted: encryptSecret(PIN), pinVersion: 1 });
}

async function failures(reviewerId: number) {
  const [row] = await getDb()
    .select({ failures: galleryReviewers.pinFailures, lockedAt: galleryReviewers.lockedAt })
    .from(galleryReviewers)
    .where(eq(galleryReviewers.id, reviewerId));
  return row;
}

async function events(galleryId: number, kind: GalleryEventKind) {
  return getDb()
    .select()
    .from(galleryEvents)
    .where(and(eq(galleryEvents.galleryId, galleryId), eq(galleryEvents.kind, kind)));
}

describe('entrar na galeria pelo link (PIN, sessão e trava)', () => {
  it('sem PIN entra direto, grava "abriu" uma vez e devolve o cookie da pessoa', async () => {
    const gallery = await createGallery({ state: 'published' });
    const { reviewer, token } = await createGalleryReviewer({ gallery });
    const now = new Date();

    const first = await enterGallery(token as string, {}, { now, meta: meta() });
    expect(first.kind).toBe('entered');
    if (first.kind !== 'entered') return;
    expect(first.firstVisit).toBe(true);
    expect(first.cookie.name).toBe(visitorCookieName(reviewer.ulid));
    expect(first.cookie.options).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: GALLERY_COOKIE_PATH,
    });
    // Sem PIN: 30 dias (nunca além da validade da galeria).
    const days = (first.cookie.options.expires.getTime() - now.getTime()) / (24 * 60 * MINUTE);
    expect(days).toBeGreaterThan(29.9);
    expect(first.cookie.value).not.toContain(token as string);

    const second = await enterGallery(token as string, {}, { now, meta: meta() });
    expect(second.kind).toBe('entered');
    // Janela de 30 min: a segunda entrada não vira outro "abriu".
    expect(await events(gallery.id, GalleryEventKind.Opened)).toHaveLength(1);
    const opened = await events(gallery.id, GalleryEventKind.Opened);
    expect(opened[0]?.ip).toBe('198.51.100.7');

    const resolved = await resolveGalleryLink(token as string, {
      now,
      sessionValue: first.cookie.value,
    });
    expect(resolved.state).toBe('ok');
    expect(resolved.state !== 'not_found' && resolved.sessionValid).toBe(true);
  });

  it('a Server Action grava o cookie HttpOnly no caminho /galeria e não devolve o token', async () => {
    const gallery = await createGallery({ state: 'published' });
    const { reviewer, token } = await createGalleryReviewer({ gallery });
    const result = await enterGalleryAction(token as string, new FormData());
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain(token as string);
    const cookie = fakeRequest.cookies.get(visitorCookieName(reviewer.ulid));
    expect(cookie?.options).toMatchObject({ httpOnly: true, path: '/galeria', sameSite: 'lax' });
  });

  it('PIN errado soma a falha com IP, diz quantas tentativas restam; o certo zera e entra', async () => {
    const gallery = await galleryWithPin();
    const { reviewer, token } = await createGalleryReviewer({ gallery });
    const now = new Date();

    const wrong = await enterGallery(
      token as string,
      { pin: '000000' },
      { now, meta: meta() },
    ).catch((error: unknown) => error);
    expect(wrong).toBeInstanceOf(ValidationError);
    expect((wrong as ValidationError).fieldErrors.pin?.[0]).toMatch(/4 tentativa/);
    expect(await failures(reviewer.id)).toMatchObject({ failures: 1, lockedAt: null });
    const failed = await events(gallery.id, GalleryEventKind.PinFailed);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.ip).toBe('198.51.100.7');
    expect(JSON.stringify(failed[0]?.details)).not.toContain('000000');

    const blank = await enterGallery(token as string, {}, { now, meta: meta() }).catch(
      (error: unknown) => error,
    );
    expect(blank).toBeInstanceOf(ValidationError);

    const ok = await enterGallery(token as string, { pin: '482 913' }, { now, meta: meta() });
    expect(ok.kind).toBe('entered');
    expect(await failures(reviewer.id)).toMatchObject({ failures: 0 });
    if (ok.kind === 'entered') {
      // Com PIN a sessão dura 12 h.
      const hours = (ok.cookie.options.expires.getTime() - now.getTime()) / (60 * MINUTE);
      expect(hours).toBeCloseTo(12, 1);
    }
  });

  it('força bruta em paralelo: no máximo 5 palpites contam por pessoa a cada 15 min', async () => {
    const gallery = await galleryWithPin();
    const { reviewer, token } = await createGalleryReviewer({ gallery });
    const now = new Date();
    const guesses = Array.from({ length: 16 }, (_, index) =>
      enterGallery(
        token as string,
        { pin: String(100000 + index) },
        { now, meta: meta(`198.51.100.${index + 10}`) },
      ).then(
        () => 'ok' as const,
        (error: unknown) =>
          error instanceof RateLimitedError
            ? ('limited' as const)
            : error instanceof ValidationError
              ? ('wrong' as const)
              : error,
      ),
    );
    const results = await Promise.all(guesses);
    expect(results.filter((result) => result === 'wrong')).toHaveLength(5);
    expect(results.filter((result) => result === 'limited')).toHaveLength(11);
    expect(await failures(reviewer.id)).toMatchObject({ failures: 5, lockedAt: null });
    expect(await events(gallery.id, GalleryEventKind.PinFailed)).toHaveLength(5);

    // Nem o PIN certo passa enquanto a janela da pessoa está cheia.
    await expect(
      enterGallery(token as string, { pin: PIN }, { now, meta: meta('198.51.100.200') }),
    ).rejects.toBeInstanceOf(RateLimitedError);
  });

  it('o 10º erro seguido trava o link (persistente); nem o PIN certo entra depois', async () => {
    const gallery = await galleryWithPin();
    const { reviewer, token } = await createGalleryReviewer({ gallery });
    const start = Date.now();
    let last: unknown;
    for (let attempt = 0; attempt < GALLERY_LIMITS.pinMaxFailures; attempt++) {
      // Cada palpite numa janela nova de 15 min (o limite por pessoa não interfere aqui).
      const now = new Date(start + attempt * 16 * MINUTE);
      last = await enterGallery(
        token as string,
        { pin: String(200000 + attempt) },
        { now, meta: meta(`203.0.113.${attempt + 1}`) },
      ).catch((error: unknown) => error);
    }
    expect(last).toMatchObject({ kind: 'unavailable', state: 'locked' });
    const row = await failures(reviewer.id);
    expect(row?.failures).toBe(GALLERY_LIMITS.pinMaxFailures);
    expect(row?.lockedAt).not.toBeNull();
    expect(await events(gallery.id, GalleryEventKind.LinkLocked)).toHaveLength(1);

    const after = await enterGallery(
      token as string,
      { pin: PIN },
      { now: new Date(start + 200 * MINUTE), meta: meta('203.0.113.99') },
    );
    expect(after).toMatchObject({ kind: 'unavailable', state: 'locked' });
  });

  it('trocar o PIN derruba a sessão: o coração com o cookie velho dá 403', async () => {
    const gallery = await galleryWithPin();
    const item = await createGalleryItem({ gallery });
    const { reviewer, token } = await createGalleryReviewer({ gallery });
    const now = new Date();
    const entered = await enterGallery(token as string, { pin: PIN }, { now, meta: meta() });
    if (entered.kind !== 'entered') throw new Error('deveria entrar');

    const okHeart = await setSelected(
      { kind: 'link', token: token as string, sessionValue: entered.cookie.value },
      { itemUlid: item.ulid, selected: 'on' },
      { now },
    );
    expect(okHeart.selected).toBe(true);

    await getDb()
      .update(galleries)
      .set({ pinVersion: 2, pinEncrypted: encryptSecret('111111') })
      .where(eq(galleries.id, gallery.id));
    const [current] = await getDb().select().from(galleries).where(eq(galleries.id, gallery.id));
    expect(verifyGallerySession(entered.cookie.value, reviewer, current as GalleryRow, now)).toBe(
      false,
    );
    await expect(
      setSelected(
        { kind: 'link', token: token as string, sessionValue: entered.cookie.value },
        { itemUlid: item.ulid, selected: '' },
        { now },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('a prova pública confere o cookie a cada pedido: sem cookie, de outra pessoa ou revogado → 404', async () => {
    const gallery = await createGallery({ state: 'published' });
    const item = await createGalleryItem({
      gallery,
      proofPath: `clients/${gallery.clientId}/galerias/${gallery.ulid}/provas/p.webp`,
      gridPath: null,
    });
    const storage = getStorage();
    const { writeFile, mkdir } = await import('node:fs/promises');
    const path = await import('node:path');
    const absolute = storage.absolutePath(item.proofPath as string);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, await jpeg(40, 30));

    const { reviewer, token } = await createGalleryReviewer({ gallery });
    const other = await createGalleryReviewer({ gallery });
    const entered = await enterGallery(token as string, {}, { meta: meta() });
    if (entered.kind !== 'entered') throw new Error('deveria entrar');

    const call = (pessoa: string, variante = 'prova') =>
      visitorMediaRoute(new Request(`http://localhost/galeria/s/${pessoa}/midia/x/${variante}`), {
        params: Promise.resolve({ pessoa, item: item.ulid, variante }),
      });

    expect((await call(reviewer.ulid)).status).toBe(404);
    fakeRequest.cookies.set(visitorCookieName(reviewer.ulid), {
      name: visitorCookieName(reviewer.ulid),
      value: entered.cookie.value,
      options: {},
    });
    const ok = await call(reviewer.ulid);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, max-age=600');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ok.headers.get('x-robots-tag')).toContain('noindex');
    // Grade sem arquivo (prova ainda não gerada): nunca cai no original.
    expect((await call(reviewer.ulid, 'grade')).status).toBe(404);
    // O cookie de uma pessoa não abre a mídia pela URL de outra.
    expect((await call(other.reviewer.ulid)).status).toBe(404);

    await getDb()
      .update(galleryReviewers)
      .set({ linkRevokedAt: new Date() })
      .where(eq(galleryReviewers.id, reviewer.id));
    expect((await call(reviewer.ulid)).status).toBe(404);
  });
});
