import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { seedQuote } from './commercial-helpers';
import { DEMO, expect, login, test, waitForHydration } from './fixtures';
import { GALLERY_PIN, reviewerLastOpenedAt, seedGallery } from './gallery-helpers';
import { configureE2ePix, seedCharge } from './payment-helpers';
import { planningClient, suffix, withDatabase } from './planning-helpers';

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
 * - Galerias (ESPEC-FASES-2-4, A.4, F.8 e F.10): `/galeria/<token>` e os arquivos da pessoa saem com
 *   `Referrer-Policy: no-referrer`, `X-Robots-Tag`, `X-Frame-Options: DENY` e `frame-ancestors
 *   'none'`; a página tem `<meta name="referrer">`; a prova sai `nosniff` e `private, max-age=600`;
 *   sem o cookie da sessão (ou antes da liberação) o arquivo dá 404; e abrir a página sem JS (a
 *   prévia do WhatsApp, um robô) não conta como "abriu".
 * - Comercial (ESPEC-FASES-2-4, A.4 e D.3, passo C13): `/orcamento/<token>`, `/contrato/<token>` e
 *   `/verificar/<código>` são prefixos de token — `no-referrer`, `X-Robots-Tag`, `DENY`,
 *   `frame-ancestors 'none'`, `no-store` e nenhum cookie, no 200 e no 404. O formulário
 *   `/verificar` (sem código no caminho) fica com os cabeçalhos comuns, mas também `no-store`; um
 *   código válido em `?codigo=` vai por redirecionamento para `/verificar/<código>`. O contrato de
 *   verdade (200) é conferido em `comercial-contrato.spec.ts`, que gera o link pela tela.
 * - Percent-encoding inválido (passo C16, achado C15-04): `/orcamento/%E0%A4%A`, `/verificar/%C0%AF`
 *   e afins davam 500 sem página. Agora o proxy responde 307 (no-store, sem cookie, com os
 *   cabeçalhos do token) para o caminho com o trecho trocado por `_invalido`, e lá a resposta é a
 *   de um token inexistente — 404 com a página "não encontrado" (200 "Documento não encontrado" no
 *   `/verificar`) e os mesmos cabeçalhos.
 * - Cobrança (ESPEC-FASES-2-4, A.4, H.2.5 e H.9; passo F4-13): `/pagar/<token>` e os arquivos
 *   `/pagar/<token>/arquivo/<ulid>` são prefixo de token — `no-referrer`, `X-Robots-Tag`, `DENY`,
 *   `frame-ancestors 'none'`, `no-store` e nenhum cookie, no 200 e no 404; o arquivo sai como
 *   anexo, `private, no-store` e `nosniff`; a prévia sem JS não mostra valor nem cliente no título
 *   (o token aparece no HTML só onde a própria URL já está: os dados de rota do Next e o link de
 *   download do título); e o percent-encoding inválido responde como um token inexistente.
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

test('galeria por link: página e arquivos com no-referrer, X-Robots-Tag, X-Frame-Options DENY e frame-ancestors none; prova nosniff e privada; sem cookie ou antes da liberação 404; GET sem JS não conta abertura', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Cabeçalhos galeria ${tag}`, []);
  const person = `Dra. Ana ${tag}`;
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    pin: GALLERY_PIN,
    reviewers: [{ name: person }],
  });
  const token = gallery.token as string;

  const expectTokenHeaders = (headers: Record<string, string>, what: string) => {
    expect(headers['referrer-policy'], what).toBe('no-referrer');
    expect(headers['x-robots-tag'], what).toBe('noindex, nofollow, noarchive');
    expect(headers['x-frame-options'], what).toBe('DENY');
    expect(headers['x-content-type-options'], what).toBe('nosniff');
  };

  // A página (sem JS, como a prévia do WhatsApp) e o 404 de um link que não existe.
  for (const [url, status] of [
    [`/galeria/${token}`, 200],
    [`/galeria/${randomBytes(32).toString('hex')}`, 404],
  ] as const) {
    const response = await page.request.get(url, { maxRedirects: 0 });
    expect(response.status(), url).toBe(status);
    const headers = response.headers();
    expectTokenHeaders(headers, url);
    expect(headers['content-security-policy'], url).toContain("frame-ancestors 'none'");
    expect(headers['cache-control'], url).toContain('no-store');
    expect(headers['set-cookie'], url).toBeUndefined();
  }
  // Abrir sem JS não conta como "abriu" (nem a entrada sem PIN nem nada grava a visita).
  expect(await reviewerLastOpenedAt(gallery.id, person)).toBeNull();

  // No navegador: a meta de referrer, o PIN e a grade; com a sessão, a visita conta.
  await page.goto(`/galeria/${token}`);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
  const pin = page.getByTestId('gallery-pin');
  await waitForHydration(pin);
  await pin.fill(GALLERY_PIN);
  await page.getByRole('button', { name: 'Entrar' }).click();
  const grid = page.getByTestId('viewer-grid');
  await expect(grid).toBeVisible();
  await expect.poll(() => reviewerLastOpenedAt(gallery.id, person)).not.toBeNull();

  // A grade da pessoa: com o cookie, privada por 10 min, nosniff e os cabeçalhos do token.
  const src = await grid.locator('img').first().getAttribute('src');
  expect(src).toMatch(
    /^\/galeria\/s\/[0-9A-HJKMNP-TV-Z]{26}\/midia\/[0-9A-HJKMNP-TV-Z]{26}\/grade$/,
  );
  const fetchFile = (url: string, credentials: RequestCredentials) =>
    page.evaluate(
      async ({ url, credentials }) => {
        // Sem o cache do navegador: a prova sai `max-age=600`, e a resposta guardada voltaria
        // sem ir ao servidor.
        const response = await fetch(url, { credentials, cache: 'no-store' });
        const headers: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          headers[key] = value;
        });
        return { status: response.status, headers };
      },
      { url, credentials },
    );
  const withCookie = await fetchFile(src as string, 'same-origin');
  expect(withCookie.status).toBe(200);
  expect(withCookie.headers['content-type']).toBe('image/webp');
  expect(withCookie.headers['cache-control']).toBe('private, max-age=600');
  expectTokenHeaders(withCookie.headers, src as string);

  // Sem o cookie da sessão: 404 (não confirma que a foto existe).
  const withoutCookie = await fetchFile(src as string, 'omit');
  expect(withoutCookie.status).toBe(404);
  expectTokenHeaders(withoutCookie.headers, `${src} sem cookie`);

  // Download antes da liberação: 404 mesmo com a sessão (o original nunca sai antes).
  const download = (src as string).replace(/\/midia\/([^/]+)\/grade$/, '/baixar/$1');
  const early = await fetchFile(download, 'same-origin');
  expect(early.status).toBe(404);
  expectTokenHeaders(early.headers, download);
});

test('comercial por link: /orcamento/, /contrato/ e /verificar/ com no-referrer, X-Robots-Tag, DENY, frame-ancestors none, no-store e sem cookie (200 e 404); /verificar sem código só no-store', async ({
  page,
}) => {
  const quote = await seedQuote('sent', 'c13cab');
  const randomToken = () => randomBytes(32).toString('hex');

  const expectTokenPage = (headers: Record<string, string>, what: string) => {
    expect(headers['referrer-policy'], what).toBe('no-referrer');
    expect(headers['x-robots-tag'], what).toBe('noindex, nofollow, noarchive');
    expect(headers['x-frame-options'], what).toBe('DENY');
    expect(headers['x-content-type-options'], what).toBe('nosniff');
    expect(headers['content-security-policy'], what).toContain("frame-ancestors 'none'");
    expect(headers['cache-control'], what).toContain('no-store');
    expect(headers['set-cookie'], what).toBeUndefined();
  };

  for (const [url, status] of [
    [`/orcamento/${quote.token}`, 200],
    [`/orcamento/${randomToken()}`, 404],
    [`/contrato/${randomToken()}`, 404],
    // Código inexistente: a página responde igual à de um código malformado (sem enumerar).
    ['/verificar/ZZZZ-ZZZZ-ZZZZ-ZZZZ', null],
    ['/verificar/nao-e-um-codigo', null],
  ] as const) {
    const response = await page.request.get(url, { maxRedirects: 0 });
    if (status !== null) {
      expect(response.status(), url).toBe(status);
    }
    expectTokenPage(response.headers(), url);
  }

  // O formulário não leva token no caminho: cabeçalhos comuns, mas nada em cache e nenhum cookie.
  const form = await page.request.get('/verificar', { maxRedirects: 0 });
  expect(form.status()).toBe(200);
  expect(form.headers()['cache-control']).toContain('no-store');
  expect(form.headers()['set-cookie']).toBeUndefined();
  // Um código bem formado em ?codigo= não fica na URL do formulário: vai para /verificar/<código>.
  const redirected = await page.request.get('/verificar?codigo=zzzz-zzzz-zzzz-zzzz', {
    maxRedirects: 0,
  });
  expect([303, 307, 308]).toContain(redirected.status());
  expect(redirected.headers().location).toMatch(/\/verificar\/[0-9A-Z-]{16,19}$/);

  // No navegador, a página do orçamento também declara o referrer (prévia antes dos cabeçalhos).
  await page.goto(`/orcamento/${quote.token}`);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
});

test('percent-encoding inválido no token (C16, C15-04): /orcamento, /contrato, /verificar, /galeria e /aprovar respondem como token inexistente, sem 500 e com os cabeçalhos do token', async ({
  page,
}) => {
  const tokenHeaders = (headers: Record<string, string>, what: string) => {
    expect(headers['referrer-policy'], what).toBe('no-referrer');
    expect(headers['x-robots-tag'], what).toBe('noindex, nofollow, noarchive');
    expect(headers['x-frame-options'], what).toBe('DENY');
    expect(headers['content-security-policy'], what).toContain("frame-ancestors 'none'");
    expect(headers['set-cookie'], what).toBeUndefined();
  };
  for (const bad of ['%E0%A4%A', '%C0%AF', 'abc%E0%A4%A']) {
    for (const [path, status, token] of [
      [`/orcamento/${bad}`, 404, true],
      [`/orcamento/${bad}/pdf`, 404, true],
      [`/contrato/${bad}`, 404, true],
      [`/contrato/${bad}/pdf`, 404, true],
      [`/verificar/${bad}`, 200, true],
      [`/galeria/${bad}`, 404, true],
      [`/aprovar/${bad}`, 404, false],
    ] as const) {
      // Primeiro o 307 do proxy para o caminho com o trecho trocado, sem cache e sem cookie.
      const hop = await page.request.get(path, { maxRedirects: 0 });
      expect(hop.status(), path).toBe(307);
      expect(new URL(hop.headers().location ?? '', 'http://x').pathname, path).toBe(
        path.replace(bad, '_invalido'),
      );
      expect(hop.headers()['cache-control'], path).toBe('no-store');
      expect(hop.headers()['set-cookie'], path).toBeUndefined();
      if (token) {
        tokenHeaders(hop.headers(), path);
      }
      // Lá, a resposta de um token inexistente.
      const response = await page.request.get(path);
      expect(response.status(), path).toBe(status);
      if (token) {
        tokenHeaders(response.headers(), path);
      }
      if (!path.endsWith('/pdf')) {
        const html = await response.text();
        // A página da rota (não o 500 sem título do Next).
        expect(html, path).toMatch(/<title>[^<]+<\/title>/);
        expect(html, path).not.toContain('Internal Server Error');
      }
    }
  }
  // No navegador, a verificação mostra o mesmo "Documento não encontrado" de um código inexistente.
  await page.goto('/verificar/%C0%AF');
  await expect(page.getByTestId('verify-not-found')).toBeVisible();
});

test('cobrança por link: /pagar/ e os arquivos com no-referrer, X-Robots-Tag, DENY, frame-ancestors none, no-store e sem cookie (200 e 404); anexo privado; encoding inválido como token inexistente', async ({
  page,
}) => {
  await configureE2ePix();
  const charge = await seedCharge({ boleto: true });
  const expectTokenPage = (headers: Record<string, string>, what: string) => {
    expect(headers['referrer-policy'], what).toBe('no-referrer');
    expect(headers['x-robots-tag'], what).toBe('noindex, nofollow, noarchive');
    expect(headers['x-frame-options'], what).toBe('DENY');
    expect(headers['x-content-type-options'], what).toBe('nosniff');
    expect(headers['content-security-policy'], what).toContain("frame-ancestors 'none'");
    expect(headers['cache-control'], what).toContain('no-store');
    expect(headers['set-cookie'], what).toBeUndefined();
  };

  for (const [url, status] of [
    [`/pagar/${charge.token}`, 200],
    [`/pagar/${randomBytes(32).toString('hex')}`, 404],
    [`/pagar/${charge.token}/arquivo/${charge.boletoFileUlid}`, 200],
    [`/pagar/${charge.token}/arquivo/${charge.hiddenFileUlid}`, 404],
    [`/pagar/${randomBytes(32).toString('hex')}/arquivo/${charge.boletoFileUlid}`, 404],
  ] as const) {
    const response = await page.request.get(url, { maxRedirects: 0 });
    expect(response.status(), url).toBe(status);
    expectTokenPage(response.headers(), url);
  }

  // O arquivo: anexo, privado e sem cache.
  const file = await page.request.get(`/pagar/${charge.token}/arquivo/${charge.boletoFileUlid}`);
  expect(file.headers()['content-disposition']).toMatch(/^attachment;/);
  expect(file.headers()['cache-control']).toBe('private, no-store');

  // A prévia sem JS (o robô do WhatsApp): título genérico, sem valor nem nome do cliente.
  const html = await (await page.request.get(`/pagar/${charge.token}`)).text();
  expect(html).toContain('<title>Cobrança — RecJota</title>');
  expect(html).toMatch(/<meta name="referrer" content="no-referrer"/);
  expect(html).not.toMatch(/<meta property="og:[^>]*1\.500/);
  expect(html).not.toMatch(/<title>[^<]*(1\.500|Padaria)/);

  // Percent-encoding inválido: 307 para o trecho trocado e lá o 404 da cobrança, com os cabeçalhos.
  const hop = await page.request.get('/pagar/%E0%A4%A', { maxRedirects: 0 });
  expect(hop.status()).toBe(307);
  expect(new URL(hop.headers().location ?? '', 'http://x').pathname).toBe('/pagar/_invalido');
  const missing = await page.request.get('/pagar/%E0%A4%A');
  expect(missing.status()).toBe(404);
  expectTokenPage(missing.headers(), '/pagar/%E0%A4%A');
  expect(await missing.text()).toContain('Cobrança não encontrada');
});

test('galeria com o prazo vencido (G1; ESPEC-FASE-5, G5-D7): "Este link expirou" com 200, noindex, no-referrer, no-store e frame-ancestors none; a mídia da pessoa 404', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Cabeçalhos prazo ${tag}`, []);
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    reviewers: [{ name: `Ana ${tag}` }],
  });
  await withDatabase((db) =>
    db.query(`update galleries set selection_due_at = now() - interval '1 hour' where id = $1`, [
      gallery.id,
    ]),
  );
  const token = gallery.token as string;
  const response = await page.request.get(`/galeria/${token}`, { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  const headers = response.headers();
  expect(headers['referrer-policy']).toBe('no-referrer');
  expect(headers['x-robots-tag']).toBe('noindex, nofollow, noarchive');
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['cache-control']).toContain('no-store');
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['set-cookie']).toBeUndefined();
  expect(await response.text()).toContain('Este link expirou');

  await page.goto(`/galeria/${token}`);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
  await expect(page.getByTestId('gallery-unavailable')).toContainText('Este link expirou');
  // A prova da pessoa (sem sessão válida e com o link expirado) não sai.
  const reviewerUlid = await withDatabase(async (db) => {
    const { rows } = await db.query<{ ulid: string }>(
      'select ulid from gallery_reviewers where gallery_id = $1 limit 1',
      [gallery.id],
    );
    return String(rows[0]?.ulid);
  });
  const item = gallery.items[0]?.ulid as string;
  const media = await page.request.get(`/galeria/s/${reviewerUlid}/midia/${item}/grade`);
  expect(media.status()).toBe(404);
});
