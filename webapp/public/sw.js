/*
 * Service worker do Recjota (PWA). Mínimo de propósito:
 *
 * - guarda em cache só o que é estático e versionado (/_next/static, ícones,
 *   manifesto) para o app abrir rápido; páginas e dados NUNCA vêm do cache
 *   (são por usuário e mudam a todo momento);
 * - sem rede, uma navegação mostra a página "Sem conexão" embutida aqui;
 * - recebe Web Push ({ title, body, url, tag }) e, no clique, abre a URL
 *   (foca uma aba já aberta do sistema quando houver).
 *
 * Registrado por src/components/pwa/service-worker-registration.tsx só em
 * produção. Mudou este arquivo? Troque a VERSION para limpar o cache antigo.
 */
const VERSION = 'v1';
const CACHE = `recjota-shell-${VERSION}`;
const PRECACHE = ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/badge-72.png'];

const OFFLINE_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Sem conexão</title>
<style>body{margin:0;padding:24px 16px;font:15px/1.55 system-ui,sans-serif;background:#f8fafc;color:#0f172a}
@media (prefers-color-scheme:dark){body{background:#020617;color:#e2e8f0}.c{background:#0f172a!important;border-color:#1e293b!important}}
.c{max-width:720px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:20px}
h1{font-size:1.25rem;margin:4px 0}p{margin:8px 0}small{color:#64748b}</style></head>
<body><div class="c" role="alert"><small>Sem conexão</small><h1>Você está sem internet</h1>
<p>O aparelho não conseguiu falar com o sistema. Nada do que você já salvou foi perdido.</p>
<p><strong>O que fazer:</strong> confira o Wi-Fi ou os dados móveis e recarregue a página.</p></div></body></html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('recjota-') && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isStaticAsset(url) {
  return (
    url.origin === self.location.origin &&
    (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/'))
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }
  const url = new URL(request.url);

  if (isStaticAsset(url)) {
    // Arquivos com hash no nome: cache primeiro, rede se não houver.
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) {
          return cached;
        }
        const response = await fetch(request);
        if (response.ok) {
          cache.put(request, response.clone());
        }
        return response;
      }),
    );
    return;
  }

  if (request.mode === 'navigate') {
    // Páginas: sempre da rede; sem rede, a página de "Sem conexão".
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(OFFLINE_HTML, {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
          }),
      ),
    );
  }
});

function sameOriginUrl(value) {
  try {
    const url = new URL(
      typeof value === 'string' && value !== '' ? value : '/',
      self.location.origin,
    );
    return url.origin === self.location.origin ? url.href : new URL('/', self.location.origin).href;
  } catch {
    return new URL('/', self.location.origin).href;
  }
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof data.title === 'string' && data.title !== '' ? data.title : 'Recjota';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-72.png',
      tag: typeof data.tag === 'string' ? data.tag : undefined,
      lang: 'pt-BR',
      data: { url: sameOriginUrl(data.url) },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = sameOriginUrl(event.notification.data?.url);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      for (const client of windows) {
        if (client.url === target && 'focus' in client) {
          return client.focus();
        }
      }
      for (const client of windows) {
        if ('navigate' in client && 'focus' in client) {
          return client
            .navigate(target)
            .then((c) => (c ? c.focus() : self.clients.openWindow(target)));
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
