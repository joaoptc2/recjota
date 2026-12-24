import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as uploadGet, POST as uploadRoute } from '@/app/api/midia/enviar/route';
import { getDb } from '@/server/db/client';
import { mediaAssets } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import { RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { jpeg, setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

/**
 * O envio de mídia fica fora do matcher do proxy (o corpo vai em stream para o disco), então a
 * regra do domínio do site (ARQUITETURA §33: no domínio do site, todo o resto vai 308 para o
 * `APP_URL`) é aplicada na própria rota (revisão adversarial da Fase 2, G13-08): o pedido não é
 * lido nem gravado ali, mesmo com um cookie de sessão antigo de antes do domínio do site.
 */

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-upload-site-');

const APP_URL = 'https://app.exemplo.com.br';

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
  vi.stubEnv('APP_URL', APP_URL);
  vi.stubEnv('SITE_HOSTS', 'exemplo.com.br,www.exemplo.com.br');
  resetEnvCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

function post(host: string, clientUlid: string, body: Buffer) {
  return uploadRoute(
    new Request(`http://localhost:3000/api/midia/enviar?cliente=${clientUlid}`, {
      method: 'POST',
      headers: {
        host,
        origin: `https://${host}`,
        accept: 'application/json',
        'content-type': 'application/octet-stream',
        'x-filename': 'foto.jpg',
      },
      body: Uint8Array.from(body),
      duplex: 'half',
    } as RequestInit),
  );
}

describe('envio de mídia no domínio do site (G13-08)', () => {
  it('POST no domínio do site: 308 para o mesmo caminho e query no APP_URL, sem ler nem gravar nada', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const content = await jpeg(40, 30);

    for (const host of ['exemplo.com.br', 'WWW.exemplo.com.br:443']) {
      const response = await post(host, client.ulid, content);
      expect(response.status, host).toBe(308);
      expect(response.headers.get('location'), host).toBe(
        `${APP_URL}/api/midia/enviar?cliente=${client.ulid}`,
      );
      expect(response.headers.get('cache-control'), host).toBe('no-store');
      expect(response.headers.get('set-cookie'), host).toBeNull();
    }
    expect(await getDb().select({ id: mediaAssets.id }).from(mediaAssets)).toHaveLength(0);
  });

  it('no host do APP_URL o envio segue normal (não é desviado)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const response = await post('app.exemplo.com.br', client.ulid, await jpeg(40, 30));
    expect(response.status).not.toBe(308);
    expect(response.headers.get('location')).toBeNull();
  });

  it('GET no domínio do site: o mesmo 308 do POST para o APP_URL (antes, o 405 do Next ali mesmo); no domínio do painel, 405 com Allow: POST, sem gravar nada', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const get = (host: string) =>
      uploadGet(
        new Request(`http://localhost:3000/api/midia/enviar?cliente=${client.ulid}&pasta=x`, {
          method: 'GET',
          headers: { host },
        }),
      );

    for (const host of ['exemplo.com.br', 'WWW.exemplo.com.br:443']) {
      const response = await get(host);
      expect(response.status, host).toBe(308);
      expect(response.headers.get('location'), host).toBe(
        `${APP_URL}/api/midia/enviar?cliente=${client.ulid}&pasta=x`,
      );
      expect(response.headers.get('cache-control'), host).toBe('no-store');
      expect(response.headers.get('set-cookie'), host).toBeNull();
      expect(await response.text(), host).toBe('');
    }

    const panel = await get('app.exemplo.com.br');
    expect(panel.status).toBe(405);
    expect(panel.headers.get('allow')).toBe('POST');
    expect(panel.headers.get('location')).toBeNull();
    expect(panel.headers.get('cache-control')).toBe('no-store');
    expect(await panel.text()).toBe('');
    expect(await getDb().select({ id: mediaAssets.id }).from(mediaAssets)).toHaveLength(0);
  });
});
