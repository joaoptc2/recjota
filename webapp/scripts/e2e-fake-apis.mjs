// Servidor HTTP falso das APIs externas para o e2e (ARQUITETURA, seção 24). Quem chama a API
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
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const port = Number(process.env.PORT ?? process.env.E2E_FAKE_APIS_PORT ?? 4100);
const fixtures = fileURLToPath(new URL('../tests/fixtures/', import.meta.url));
const fixture = (name) => readFileSync(`${fixtures}${name}`, 'utf8');
const ALL_SCOPES =
  'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments';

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
