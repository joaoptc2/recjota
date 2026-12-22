// Servidor HTTP falso das APIs externas para o e2e (ARQUITETURA, seções 24 e 26). Quem chama a API
// no e2e é o servidor do Next e o worker, fora do processo do teste: o MockAgent não os
// alcança. Com INTEGRATIONS_FAKE_BASE_URL=http://127.0.0.1:<porta>, o servidor da aplicação
// manda `https://graph.instagram.com/v23.0/me` para `http://127.0.0.1:<porta>/graph.instagram.com/v23.0/me`
// (src/server/integrations/endpoints.ts). Aqui respondemos com as fixtures reais de
// tests/fixtures, sem estado: o cenário vai no `code` da autorização, que o teste escolhe ao
// interceptar o redirecionamento para o Instagram (`page.route`).
//
//   code = "e2e." + base64url(JSON.stringify({ id, u, n?, perms?, fail? }))
//     id     user_id da conta profissional (o external_id)
//     u      username; n = nome (padrão: o username)
//     perms  permissões devolvidas na troca do code (padrão: os três escopos)
//     fail   "190" → a troca do code devolve o erro 190 da fixture
//
// O token curto é "IGshort.<code>", o longo "IGAAlong.<code>": o /me lê o cenário do token.
//
// Publicação (motor do passo C2): o cenário vem do token de acesso da conta, que o teste grava
// cifrado no banco — "IGAApub." + base64url(JSON.stringify({ fail?, msg?, quota? })):
//   fail   "container" → o POST /media devolve o erro 100 (mídia recusada, permanente) com
//          `msg` no error_user_msg (padrão: o da fixture)
//   quota  uso informado pelo content_publishing_limit (padrão 3; 50 esgota)
// O POST /media baixa a image_url/video_url como a Meta faria e exige 200 com o corpo
// (senão, o erro 9004 de "Media download has failed"); cada download (status, Content-Length,
// Content-Type, Transfer-Encoding, bytes) fica em GET /__downloads. Containers ficam FINISHED na primeira consulta; o permalink é
// https://www.instagram.com/p/E2E<mídia>/.
//
// Métricas (passo D1, ARQUITETURA seção 27): GET /{id}?fields=followers_count,… (a conta),
// GET /{id}/insights (série com period=day; total_value com metric_type=total_value), GET
// /{mídia}?fields=like_count,… e GET /{mídia}/insights, com as fixtures reais. Como a API de
// hoje, `impressions` não existe mais: o pedido que a inclui recebe o erro 100 (o coletor cai
// para o conjunto menor). O token "IGAAmet." + base64url(JSON.stringify({ fail? })) escolhe o
// cenário: fail "190" → toda chamada de métrica devolve o erro 190 (token revogado). Qualquer
// outro token (inclusive o "IGAApub." da publicação) segue o caminho feliz.
//
// Nuvem (passo C3, ARQUITETURA seção 26): Google Drive e OneDrive no mesmo esquema sem estado,
// salvo a lista do Google, que guarda (por conta) os arquivos que o app já leu: com o escopo
// drive.file, o Google só mostra ao app o que foi escolhido no Picker.
//   code = "e2e." + base64url(JSON.stringify({ email, name?, fail?, scope?, folder?, long?, empty? }))
//     email  conta do provedor (o id da conta sai de um hash dele)
//     fail   "grant" → a troca do code e a renovação devolvem o invalid_grant da fixture;
//            "list" → a lista do OneDrive responde 503 (o erro aparece junto da lista)
//     scope  escopos devolvidos (padrão: os pedidos; sem drive.file/Files.Read → recusado)
//     folder nome da pasta da raiz do OneDrive (padrão "Campanha de Natal")
//     long   nome de um arquivo da raiz do OneDrive (para o teste de nome longo)
//     empty  true → a raiz do OneDrive não tem nada (o vazio "Esta pasta está vazia.")
// Tokens: Google "ya29.e2e.<code>" / "1//e2e.<code>"; Microsoft "EwB.e2e.<code>" /
// "M.C5.e2e.<code>". Arquivos: id "img.<base64url(nome)>" (JPEG gerado com a cor do id),
// "doc.<base64url(nome)>" (planilha, não é mídia) e "fld.<base64url(nome)>" (pasta). O download
// do OneDrive responde 302 para /cdn/<id> (como o link pré-assinado), que recusa Authorization.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const port = Number(process.env.PORT ?? process.env.E2E_FAKE_APIS_PORT ?? 4100);
const fixtures = fileURLToPath(new URL('../tests/fixtures/', import.meta.url));
const fixture = (name) => readFileSync(`${fixtures}${name}`, 'utf8');
const ALL_SCOPES =
  'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_insights';

function scenarioOf(code) {
  if (typeof code !== 'string' || !code.startsWith('e2e.')) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(code.slice(4), 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function send(response, status, body, type = 'application/json') {
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  response.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function pubScenario(token) {
  if (typeof token !== 'string' || !token.startsWith('IGAApub.')) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(token.slice(8), 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/** Downloads feitos pelo POST /media (o que a Meta veria ao baixar a mídia). */
const downloads = [];
let sequence = 0;
const GRAPH_PREFIX = '/graph.instagram.com/v23.0/';

async function downloadMedia(url) {
  try {
    const answer = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    const body = Buffer.from(await answer.arrayBuffer());
    const record = {
      url: new URL(url).pathname,
      status: answer.status,
      contentLength: answer.headers.get('content-length'),
      contentType: answer.headers.get('content-type'),
      transferEncoding: answer.headers.get('transfer-encoding'),
      bytes: body.length,
    };
    downloads.push(record);
    return record;
  } catch (error) {
    const record = {
      url,
      status: 0,
      contentLength: null,
      contentType: null,
      bytes: 0,
      error: String(error),
    };
    downloads.push(record);
    return record;
  }
}

/** Rotas de publicação da Graph API (motor do passo C2). Devolve false se não for uma delas. */
async function publishing(request, response, url) {
  const path = url.pathname;
  if (!path.startsWith(GRAPH_PREFIX)) {
    return false;
  }
  const parts = path.slice(GRAPH_PREFIX.length).split('/');
  if (request.method === 'GET' && parts.length === 2 && parts[1] === 'content_publishing_limit') {
    const scenario = pubScenario(url.searchParams.get('access_token'));
    if (scenario === null) {
      send(response, 400, fixture('instagram/error_190.json'));
      return true;
    }
    const limit = JSON.parse(fixture('instagram/content_publishing_limit.json'));
    limit.data[0].quota_usage = scenario.quota ?? 3;
    send(response, 200, limit);
    return true;
  }
  if (request.method === 'POST' && parts.length === 2 && parts[1] === 'media') {
    const form = new URLSearchParams(await readBody(request));
    const scenario = pubScenario(form.get('access_token'));
    if (scenario === null) {
      send(response, 400, fixture('instagram/error_190.json'));
      return true;
    }
    if (scenario.fail === 'container') {
      const error = JSON.parse(fixture('instagram/error_100_media.json'));
      if (typeof scenario.msg === 'string') {
        error.error.error_user_msg = scenario.msg;
      }
      send(response, 400, error);
      return true;
    }
    const mediaUrl = form.get('image_url') ?? form.get('video_url');
    if (mediaUrl !== null) {
      // Baixa como a Meta faria. Exige 200 e o corpo inteiro; o Content-Length fica só anotado
      // em /__downloads (o servidor de verdade do Next não o manda; se a Meta real o exige, só
      // a publicação real confirma — PENDENCIAS, ARQUITETURA seção 25).
      const got = await downloadMedia(mediaUrl);
      if (got.status !== 200 || got.bytes === 0) {
        send(response, 400, {
          error: {
            message: `Media download has failed. The media URI doesn't meet our requirements. (e2e: status ${got.status}, ${got.bytes} bytes${got.error ? `, ${got.error}` : ''})`,
            type: 'OAuthException',
            code: 9004,
            error_subcode: 2207052,
            fbtrace_id: 'E2Edownload',
          },
        });
        return true;
      }
    }
    sequence += 1;
    send(response, 200, { id: `9${Date.now()}${sequence}` });
    return true;
  }
  if (request.method === 'POST' && parts.length === 2 && parts[1] === 'media_publish') {
    const form = new URLSearchParams(await readBody(request));
    if (pubScenario(form.get('access_token')) === null || !form.get('creation_id')) {
      send(response, 400, fixture('instagram/error_100_media.json'));
      return true;
    }
    sequence += 1;
    send(response, 200, { id: `8${Date.now()}${sequence}` });
    return true;
  }
  if (request.method === 'POST' && parts.length === 2 && parts[1] === 'comments') {
    send(response, 200, fixture('instagram/comment.json'));
    return true;
  }
  if (request.method === 'GET' && parts.length === 1) {
    const fields = url.searchParams.get('fields');
    if (fields === 'status_code,status') {
      const finished = JSON.parse(fixture('instagram/container_status_finished.json'));
      send(response, 200, { ...finished, id: parts[0] });
      return true;
    }
    if (fields === 'permalink') {
      send(response, 200, {
        id: parts[0],
        permalink: `https://www.instagram.com/p/E2E${parts[0]}/`,
      });
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Métricas (passo D1)

function metricsScenario(token) {
  if (typeof token !== 'string' || !token.startsWith('IGAAmet.')) {
    return {};
  }
  try {
    return JSON.parse(Buffer.from(token.slice(8), 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}

const ACCOUNT_FIELDS = 'followers_count,follows_count,media_count';
const MEDIA_FIELDS = 'like_count,comments_count,media_type,media_product_type';

/** Rotas de métricas da Graph API (coleta do passo D1). Devolve false se não for uma delas. */
function insights(request, response, url) {
  const path = url.pathname;
  if (request.method !== 'GET' || !path.startsWith(GRAPH_PREFIX)) {
    return false;
  }
  const parts = path.slice(GRAPH_PREFIX.length).split('/');
  const fields = url.searchParams.get('fields');
  const isInsights = parts.length === 2 && parts[1] === 'insights';
  const isFields = parts.length === 1 && (fields === ACCOUNT_FIELDS || fields === MEDIA_FIELDS);
  if (!isInsights && !isFields) {
    return false;
  }
  if (metricsScenario(url.searchParams.get('access_token')).fail === '190') {
    send(response, 400, fixture('instagram/error_190.json'));
    return true;
  }
  if (isFields) {
    const name = fields === ACCOUNT_FIELDS ? 'account_fields' : 'media_fields';
    send(response, 200, { ...JSON.parse(fixture(`instagram/${name}.json`)), id: parts[0] });
    return true;
  }
  const metric = url.searchParams.get('metric') ?? '';
  if (metric.split(',').includes('impressions')) {
    send(response, 400, fixture('instagram/error_100_metric.json'));
    return true;
  }
  if (url.searchParams.get('metric_type') === 'total_value') {
    send(response, 200, fixture('instagram/account_insights_total_value.json'));
    return true;
  }
  if (url.searchParams.get('period') === 'day') {
    send(response, 200, fixture('instagram/account_insights_series.json'));
    return true;
  }
  // Insights da mídia (sem `period`): o conjunto do feed.
  send(response, 200, fixture('instagram/media_insights_feed.json'));
  return true;
}

// ---------------------------------------------------------------------------
// Nuvem (Google Drive e OneDrive)

const GOOGLE_SCOPES =
  'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email openid';
const MS_SCOPES = 'Files.Read Sites.Read.All User.Read openid email profile offline_access';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const images = new Map();
/** Arquivos do Google que o app já leu, por conta (o que o drive.file deixa listar). */
const googleSeen = new Map();

function hashOf(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

function nameOf(id) {
  try {
    return Buffer.from(id.slice(4), 'base64url').toString('utf8');
  } catch {
    return 'sem-nome';
  }
}

/** JPEG 640×480 com a cor derivada do id (conteúdo e checksum diferentes por arquivo). */
async function imageFor(id) {
  let image = images.get(id);
  if (image === undefined) {
    const hash = hashOf(id);
    const background = {
      r: Number.parseInt(hash.slice(0, 2), 16),
      g: Number.parseInt(hash.slice(2, 4), 16),
      b: Number.parseInt(hash.slice(4, 6), 16),
    };
    image = await sharp({ create: { width: 640, height: 480, channels: 3, background } })
      .jpeg({ quality: 80 })
      .toBuffer();
    images.set(id, image);
  }
  return image;
}

function bearerScenario(request, prefix) {
  const header = request.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  return token.startsWith(prefix) ? scenarioOf(token.slice(prefix.length)) : null;
}

function tokenScenario(form, refreshPrefix) {
  if (form.get('grant_type') === 'refresh_token') {
    const refresh = form.get('refresh_token') ?? '';
    return refresh.startsWith(refreshPrefix)
      ? {
          code: refresh.slice(refreshPrefix.length),
          scenario: scenarioOf(refresh.slice(refreshPrefix.length)),
        }
      : null;
  }
  if (form.get('grant_type') === 'authorization_code') {
    const code = form.get('code') ?? '';
    return { code, scenario: scenarioOf(code) };
  }
  return null;
}

async function googleFile(id) {
  if (id.startsWith('img.')) {
    const image = await imageFor(id);
    return { id, name: nameOf(id), mimeType: 'image/jpeg', size: String(image.length) };
  }
  return null;
}

async function oneDriveItem(id) {
  if (id.startsWith('fld.')) {
    return { id, name: nameOf(id), size: 0, folder: { childCount: 2 } };
  }
  if (id.startsWith('doc.')) {
    return { id, name: nameOf(id), size: 12_000, file: { mimeType: XLSX } };
  }
  if (id.startsWith('img.')) {
    const image = await imageFor(id);
    return { id, name: nameOf(id), size: image.length, file: { mimeType: 'image/jpeg' } };
  }
  return null;
}

const encodeId = (prefix, name) => `${prefix}.${Buffer.from(name).toString('base64url')}`;

/** Rotas da nuvem. Devolve false se não for uma delas. */
async function cloud(request, response, url) {
  const path = url.pathname;
  if (request.method === 'POST' && path === '/oauth2.googleapis.com/token') {
    const form = new URLSearchParams(await readBody(request));
    const found = tokenScenario(form, '1//e2e.');
    if (found === null || found.scenario === null) {
      send(response, 400, fixture('google/invalid_grant.json'));
      return true;
    }
    if (found.scenario.fail === 'grant') {
      send(response, 400, fixture('google/invalid_grant.json'));
      return true;
    }
    send(response, 200, {
      access_token: `ya29.e2e.${found.code}`,
      expires_in: 3599,
      ...(form.get('grant_type') === 'authorization_code'
        ? { refresh_token: `1//e2e.${found.code}` }
        : {}),
      scope: found.scenario.scope ?? GOOGLE_SCOPES,
      token_type: 'Bearer',
    });
    return true;
  }
  if (request.method === 'POST' && path === '/login.microsoftonline.com/common/oauth2/v2.0/token') {
    const form = new URLSearchParams(await readBody(request));
    const found = tokenScenario(form, 'M.C5.e2e.');
    if (found === null || found.scenario === null || found.scenario.fail === 'grant') {
      send(response, 400, fixture('microsoft/invalid_grant.json'));
      return true;
    }
    send(response, 200, {
      token_type: 'Bearer',
      scope: found.scenario.scope ?? MS_SCOPES,
      expires_in: 3600,
      access_token: `EwB.e2e.${found.code}`,
      refresh_token: `M.C5.e2e.${found.code}`,
    });
    return true;
  }
  if (path.startsWith('/www.googleapis.com/')) {
    const scenario = bearerScenario(request, 'ya29.e2e.');
    if (scenario === null) {
      send(response, 401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'e2e' } });
      return true;
    }
    if (request.method === 'GET' && path === '/www.googleapis.com/oauth2/v3/userinfo') {
      send(response, 200, {
        sub: hashOf(scenario.email).slice(0, 21),
        email: scenario.email,
        name: scenario.name ?? scenario.email,
      });
      return true;
    }
    if (request.method === 'GET' && path === '/www.googleapis.com/drive/v3/files') {
      // O Google só mostra o que já foi escolhido no seletor: a lista começa vazia e ganha os
      // arquivos que o app leu por esta conta.
      const seen = [...(googleSeen.get(scenario.email) ?? [])];
      send(response, 200, { files: await Promise.all(seen.map((id) => googleFile(id))) });
      return true;
    }
    const prefix = '/www.googleapis.com/drive/v3/files/';
    if (request.method === 'GET' && path.startsWith(prefix)) {
      const id = decodeURIComponent(path.slice(prefix.length));
      const file = await googleFile(id);
      if (file === null) {
        send(response, 404, fixture('google/file_not_found.json'));
        return true;
      }
      const seen = googleSeen.get(scenario.email) ?? new Set();
      seen.add(id);
      googleSeen.set(scenario.email, seen);
      if (url.searchParams.get('alt') === 'media') {
        const image = await imageFor(id);
        response.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': image.length });
        response.end(image);
        return true;
      }
      send(response, 200, file);
      return true;
    }
    return false;
  }
  if (path.startsWith('/graph.microsoft.com/v1.0/')) {
    const scenario = bearerScenario(request, 'EwB.e2e.');
    if (scenario === null) {
      send(response, 401, { error: { code: 'InvalidAuthenticationToken', message: 'e2e' } });
      return true;
    }
    const rest = path.slice('/graph.microsoft.com/v1.0'.length);
    if (request.method === 'GET' && rest === '/me') {
      send(response, 200, {
        id: `ms-${hashOf(scenario.email).slice(0, 24)}`,
        displayName: scenario.name ?? scenario.email,
        mail: scenario.email,
        userPrincipalName: scenario.email,
      });
      return true;
    }
    if (scenario.fail === 'list' && /\/children$/.test(rest)) {
      send(response, 503, { error: { code: 'serviceNotAvailable', message: 'e2e' } });
      return true;
    }
    if (request.method === 'GET' && rest === '/me/drive/root/children') {
      if (scenario.empty === true) {
        send(response, 200, { value: [] });
        return true;
      }
      const value = [await oneDriveItem(encodeId('fld', scenario.folder ?? 'Campanha de Natal'))];
      if (typeof scenario.long === 'string') {
        value.push(await oneDriveItem(encodeId('img', scenario.long)));
      }
      send(response, 200, { value });
      return true;
    }
    const match = /^\/me\/drive\/items\/([^/]+)(\/children|\/content)?$/.exec(rest);
    if (request.method === 'GET' && match !== null) {
      const id = decodeURIComponent(match[1]);
      if (match[2] === '/children') {
        const folder = nameOf(id);
        send(response, 200, {
          value: [
            await oneDriveItem(encodeId('img', `vitrine-${hashOf(folder).slice(0, 6)}.jpg`)),
            await oneDriveItem(encodeId('doc', 'precos.xlsx')),
          ],
        });
        return true;
      }
      const item = await oneDriveItem(id);
      if (item === null) {
        send(response, 404, fixture('microsoft/item_not_found.json'));
        return true;
      }
      if (match[2] === '/content') {
        response.writeHead(302, {
          Location: `http://127.0.0.1:${port}/cdn/${encodeURIComponent(id)}`,
        });
        response.end();
        return true;
      }
      send(response, 200, item);
      return true;
    }
    return false;
  }
  if (request.method === 'GET' && path.startsWith('/cdn/')) {
    // O link pré-assinado não aceita o token (o cliente tem de tirá-lo ao seguir o 302).
    if (request.headers.authorization !== undefined) {
      send(response, 400, { error: 'o link pré-assinado não aceita Authorization' });
      return true;
    }
    const image = await imageFor(decodeURIComponent(path.slice(5)));
    response.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': image.length });
    response.end(image);
    return true;
  }
  return false;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
  const path = url.pathname;
  try {
    if (path === '/__health') {
      return send(response, 200, 'ok', 'text/plain');
    }
    if (request.method === 'POST' && path === '/api.instagram.com/oauth/access_token') {
      const form = new URLSearchParams(await readBody(request));
      const scenario = scenarioOf(form.get('code'));
      if (scenario === null || form.get('grant_type') !== 'authorization_code') {
        return send(response, 400, fixture('instagram/error_100_media.json'));
      }
      if (scenario.fail === '190') {
        return send(response, 400, fixture('instagram/error_190.json'));
      }
      // A API real devolve user_id como número JSON acima de 2^53 (como na
      // fixture oauth_access_token.json); o texto bruto mantém todos os dígitos
      // e o cliente os preserva ao ler (parseMetaJson).
      const body = JSON.stringify({
        data: [
          {
            access_token: `IGshort.${form.get('code')}`,
            user_id: '__IG_USER_ID__',
            permissions: scenario.perms ?? ALL_SCOPES,
          },
        ],
      }).replace('"__IG_USER_ID__"', '9010384112255891');
      return send(response, 200, body);
    }
    if (request.method === 'GET' && path === '/graph.instagram.com/v23.0/access_token') {
      const token = url.searchParams.get('access_token') ?? '';
      if (!token.startsWith('IGshort.')) {
        return send(response, 400, fixture('instagram/error_190.json'));
      }
      const long = JSON.parse(fixture('instagram/long_lived_token.json'));
      return send(response, 200, { ...long, access_token: `IGAAlong.${token.slice(8)}` });
    }
    if (request.method === 'GET' && path === '/graph.instagram.com/v23.0/me') {
      const token = url.searchParams.get('access_token') ?? '';
      const scenario = token.startsWith('IGAAlong.') ? scenarioOf(token.slice(9)) : null;
      if (scenario === null) {
        return send(response, 400, fixture('instagram/error_190.json'));
      }
      const me = JSON.parse(fixture('instagram/me.json'));
      return send(response, 200, {
        ...me,
        user_id: String(scenario.id),
        username: scenario.u,
        name: scenario.n ?? scenario.u,
      });
    }
    if (request.method === 'GET' && path === '/graph.instagram.com/v23.0/refresh_access_token') {
      return send(response, 200, fixture('instagram/refresh_access_token.json'));
    }
    if (request.method === 'GET' && path === '/__downloads') {
      return send(response, 200, downloads);
    }
    if (await publishing(request, response, url)) {
      return;
    }
    if (insights(request, response, url)) {
      return;
    }
    if (await cloud(request, response, url)) {
      return;
    }
    return send(response, 404, {
      error: { message: `Rota falsa desconhecida: ${path}`, code: 100 },
    });
  } catch (error) {
    return send(response, 500, { error: { message: String(error), code: 2 } });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`APIs falsas do e2e em http://127.0.0.1:${port}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
