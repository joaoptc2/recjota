/*
 * Service worker do Recjota (PWA). Mínimo de propósito:
 *
 * - guarda em cache só o que é estático e versionado (/_next/static, ícones,
 *   manifesto) para o app abrir rápido; páginas e dados NUNCA vêm do cache
 *   (são por usuário e mudam a todo momento);
 * - sem rede, uma navegação mostra a página "Sem conexão" embutida aqui, com
 *   "Tentar de novo" e a volta sozinha quando a conexão volta;
 * - recebe Web Push ({ title, body, url, tag }) e, no clique, abre a URL
 *   (foca uma aba já aberta do sistema quando houver).
 *
 * Registrado por src/components/pwa/service-worker-registration.tsx só em
 * produção. Mudou este arquivo? Troque a VERSION para limpar o cache antigo.
 */
const VERSION = 'v2';
const CACHE = `recjota-shell-${VERSION}`;
const PRECACHE = ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/badge-72.png'];

/*
 * "Sem conexão": o app instalado (manifesto com display standalone) não tem barra nem botão de
 * recarregar, e no iPhone não há puxar para atualizar. A página tem o link "Tentar de novo"
 * (`href=""` abre o mesmo endereço, sem JavaScript) e volta sozinha quando a conexão volta: com o
 * aparelho on-line (o evento `online`, ou já on-line ao abrir, quando o que caiu foi o caminho até
 * o servidor), confere um arquivo estático pequeno (HEAD, fora deste service worker) e só então
 * recarrega; se não respondeu, tenta de novo em 1 s, 2 s, 4 s… até 30 s (a contagem sobrevive à
 * recarga por 1 minuto, em `sessionStorage`, para não recarregar sem parar). A resposta é montada
 * aqui, sem CSP: o script curto roda e aplica o tema salvo (`recjota:theme`, como o resto do app;
 * sem ele, o do sistema). Cores com contraste de 4,5:1 nos dois temas (o texto pequeno e o link).
 */
const OFFLINE_DARK =
  '--bg:#020617;--fg:#e2e8f0;--card:#0f172a;--line:#1e293b;--muted:#94a3b8;--btn:#a5b4fc;--btnfg:#0f172a';
const OFFLINE_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex, nofollow"><title>Sem conexão</title>
<script>try{var t=localStorage.getItem('recjota:theme');if(t==='dark'||t==='light'){document.documentElement.className=t==='dark'?'d':'l'}}catch(e){}
(function(){var k='recjota:offline-retry',n=0,w=0;try{var s=JSON.parse(sessionStorage.getItem(k)||'null');if(s&&Date.now()-s.at<60000){n=s.n}}catch(e){}
function later(){clearTimeout(w);w=setTimeout(check,Math.min(30000,1000*Math.pow(2,n++)))}
function check(){clearTimeout(w);if(!navigator.onLine){return}fetch('/icons/icon-192.png',{method:'HEAD',cache:'no-store'}).then(function(r){if(!r.ok){later();return}try{sessionStorage.setItem(k,JSON.stringify({n:n+1,at:Date.now()}))}catch(e){}location.reload()},later)}
addEventListener('online',check);if(navigator.onLine){later()}})()</script>
<style>:root{--bg:#f8fafc;--fg:#0f172a;--card:#fff;--line:#e2e8f0;--muted:#475569;--btn:#4338ca;--btnfg:#fff}
@media (prefers-color-scheme:dark){:root:not(.l){${OFFLINE_DARK}}}:root.d{${OFFLINE_DARK}}
body{margin:0;padding:24px 16px;font:15px/1.55 system-ui,sans-serif;background:var(--bg);color:var(--fg)}
.c{max-width:720px;margin:0 auto;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:20px;overflow-wrap:anywhere}
h1{font-size:1.25rem;margin:4px 0}p{margin:8px 0}small{color:var(--muted)}
a.b{display:inline-block;margin-top:12px;padding:10px 16px;border-radius:8px;background:var(--btn);color:var(--btnfg);font-weight:600;text-decoration:none}
a.b:focus-visible{outline:2px solid var(--btn);outline-offset:2px}</style></head>
<body><div class="c" role="alert"><small>Sem conexão</small><h1>Você está sem internet</h1>
<p>O aparelho não conseguiu falar com o sistema. Nada do que você já salvou foi perdido.</p>
<p><strong>O que fazer:</strong> confira o Wi-Fi ou os dados móveis e toque em "Tentar de novo". Quando a conexão voltar, a página abre sozinha.</p>
<a class="b" href="">Tentar de novo</a></div></body></html>`;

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
