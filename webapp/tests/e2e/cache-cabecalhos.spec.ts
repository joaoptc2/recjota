import sharp from 'sharp';
import { DEMO, expect, login, test, waitForHydration } from './fixtures';
import { planningClient, suffix } from './planning-helpers';

/**
 * Revisão E3 (grupo Servidor), no servidor de produção do e2e:
 *
 * - SEG-MIDIA-CACHE-POS-LOGOUT: a mídia autenticada saía com `private, max-age=3600`; num
 *   aparelho compartilhado, depois de "Sair", o mesmo navegador abria a URL da mídia do cache HTTP
 *   (também pelo service worker, cujo `fetch` usa esse cache) por até 1 hora, sem sessão e sem
 *   passar pela policy. Agora é `private, no-cache` com `ETag`: o navegador revalida a cada uso e,
 *   sem sessão, recebe 401.
 * - E2-PREFETCH-CABECALHOS: o matcher do proxy pula as requisições com `purpose: prefetch` ou
 *   `next-router-prefetch`, e qualquer cliente pode mandá-las. A página avulsa de route handler
 *   (o 403 do callback OAuth, o 404 do backup) voltou a levar a CSP `default-src 'none'`, o
 *   `nosniff` e o `no-referrer` dela; com o proxy, valem os do proxy.
 */

async function uniquePng(): Promise<Buffer> {
  const seed = Number.parseInt(suffix(), 16);
  return sharp({
    create: {
      width: 64 + (seed % 64),
      height: 48,
      channels: 3,
      background: { r: seed & 0xff, g: (seed >> 8) & 0xff, b: (seed >> 16) & 0xff },
    },
  })
    .png()
    .toBuffer();
}

test('mídia autenticada: "private, no-cache" com ETag e, depois de "Sair", a mesma URL no mesmo navegador não abre do cache — revalida e recebe 401 (revisão E3)', async ({
  page,
}) => {
  const client = await planningClient(`Cache Mídia ${suffix()}`);
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  const origin = new URL(page.url()).origin;

  const uploaded = await page.request.post(`/api/midia/enviar?cliente=${client.ulid}`, {
    headers: {
      origin,
      accept: 'application/json',
      'content-type': 'application/octet-stream',
      'x-filename': encodeURIComponent(`cache-${suffix()}.png`),
    },
    data: await uniquePng(),
  });
  expect(uploaded.status()).toBe(200);
  const body = (await uploaded.json()) as { ok: boolean; data: { ulid: string } };
  expect(body.ok).toBe(true);
  const mediaUrl = `/api/midia/${body.data.ulid}/original`;

  // `fetch` da própria página segue o cache HTTP do navegador como o <img> (modo "default"): uma
  // resposta ainda válida no cache volta com o status 200 de quando foi guardada, sem ir ao
  // servidor. A navegação direta não serve aqui: o 401 sem corpo vira download no Chromium.
  const fetchMedia = () =>
    page.evaluate(async (url) => {
      const response = await fetch(url, { credentials: 'same-origin' });
      return {
        status: response.status,
        cacheControl: response.headers.get('cache-control'),
        etag: response.headers.get('etag'),
      };
    }, mediaUrl);

  const first = await fetchMedia();
  expect(first.status).toBe(200);
  expect(first.cacheControl).toBe('private, no-cache');
  expect(first.etag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]+"$/);

  // Com a sessão, de novo: revalida (304 no servidor) e a página recebe a mesma imagem.
  const again = await fetchMedia();
  expect(again.status).toBe(200);
  expect(again.etag).toBe(first.etag);

  const logout = page.getByRole('button', { name: 'Sair' }).filter({ visible: true }).first();
  await waitForHydration(logout);
  await logout.click();
  await expect(page).toHaveURL(/\/entrar$/);
  expect(await page.context().cookies()).toEqual([]);

  // Mesmo navegador, mesma URL: sem sessão, a revalidação dá 401 (antes: 200 do cache por 1 hora).
  const afterLogout = await fetchMedia();
  expect(afterLogout.status).toBe(401);
  expect(afterLogout.cacheControl).toBe('no-store');
});

test('página avulsa de route handler com o proxy pulado (purpose: prefetch, next-router-prefetch): 403 do callback OAuth e 404 do backup saem com a CSP "none", nosniff e no-referrer próprios; sem esses cabeçalhos, valem os do proxy (revisão E3)', async ({
  page,
}) => {
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  const pages = [
    { url: `/api/oauth/instagram/callback?state=${suffix()}&code=${suffix()}`, status: 403 },
    { url: '/painel/configuracoes/backups/recjota-20000101-000000.sql.gz', status: 404 },
  ];
  for (const { url, status } of pages) {
    const prefetchHeaders: Array<Record<string, string>> = [
      { purpose: 'prefetch' },
      { 'next-router-prefetch': '1' },
    ];
    for (const prefetch of prefetchHeaders) {
      const response = await page.request.get(url, { headers: prefetch, maxRedirects: 0 });
      const what = `${url} com ${Object.keys(prefetch)[0]}`;
      expect(response.status(), what).toBe(status);
      const headers = response.headers();
      expect(headers['content-type'], what).toContain('text/html');
      expect(headers['content-security-policy'], what).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
      expect(headers['x-content-type-options'], what).toBe('nosniff');
      expect(headers['referrer-policy'], what).toBe('no-referrer');
      expect(headers['cache-control'], what).toBe('no-store');
    }
    // Pelo caminho comum, o proxy grava os dele e eles vencem (o Next não troca o que o proxy
    // já gravou): a CSP com nonce e o Referrer-Policy das páginas.
    const plain = await page.request.get(url, { maxRedirects: 0 });
    expect(plain.status(), url).toBe(status);
    expect(plain.headers()['content-security-policy'], url).toMatch(
      /^default-src 'self';.*script-src 'self' 'nonce-[^']+' 'strict-dynamic'/,
    );
    expect(plain.headers()['referrer-policy'], url).toBe('strict-origin-when-cross-origin');
    expect(plain.headers()['x-frame-options'], url).toBe('SAMEORIGIN');
  }
});
