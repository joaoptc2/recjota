import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

/**
 * O preload `docker/http-timeouts.cjs` (Dockerfile: `NODE_OPTIONS=--require …`) desliga o
 * `requestTimeout` do servidor do web (ARQUITETURA §12, DEPLOY.md 7): o Node dá 300 s para receber
 * a requisição inteira e cortava com 408 o envio de vídeo lento que continuava chegando.
 *
 * Cada caso roda num processo Node à parte (com e sem o preload): o servidor e o cliente lento são
 * do próprio processo filho, com prazos curtos no lugar dos 300 s, e o filho imprime o resultado.
 */

const root = fileURLToPath(new URL('../../../', import.meta.url));
const PRELOAD = path.join(root, 'docker', 'http-timeouts.cjs');
const run = promisify(execFile);

/**
 * Sobe um servidor com `requestTimeout` de 1,5 s (e `headersTimeout` de 1 s, a mesma relação do
 * padrão do Node), manda os cabeçalhos de uma vez e o corpo de 30 KB em pedaços de 1 KB a cada
 * 100 ms (3 s ao todo, o dobro do prazo, sem nunca parar) e diz o que o servidor respondeu.
 */
const SLOW_UPLOAD = `
const http = require('node:http');
const net = require('node:net');
const server = http.createServer(
  { requestTimeout: 1500, headersTimeout: 1000, connectionsCheckingInterval: 100 },
  (req, res) => {
    let bytes = 0;
    req.on('data', (chunk) => { bytes += chunk.length; });
    req.on('end', () => { res.end(String(bytes)); });
  },
);
const settings = { requestTimeout: server.requestTimeout, headersTimeout: server.headersTimeout };
server.listen(0, '127.0.0.1', () => {
  const started = Date.now();
  const socket = net.connect(server.address().port, '127.0.0.1');
  const total = 30 * 1024;
  let sent = 0;
  let answer = '';
  socket.on('data', (data) => { answer += data.toString(); });
  socket.on('error', () => {});
  socket.on('close', () => {
    clearInterval(timer);
    const status = Number(/^HTTP\\/1\\.1 (\\d{3})/.exec(answer)?.[1] ?? 0);
    console.log(JSON.stringify({ ...settings, status, body: answer.split('\\r\\n\\r\\n')[1] ?? '', ms: Date.now() - started }));
    server.close();
  });
  socket.write('POST /api/midia/enviar HTTP/1.1\\r\\nHost: x\\r\\nConnection: close\\r\\nContent-Length: ' + total + '\\r\\n\\r\\n');
  const timer = setInterval(() => {
    if (sent >= total || socket.destroyed) { clearInterval(timer); return; }
    socket.write(Buffer.alloc(1024, 120));
    sent += 1024;
  }, 100);
});
`;

/** Os prazos de um servidor criado sem opções (o que o Next standalone faz). */
const DEFAULTS = `
const http = require('node:http');
const https = require('node:https');
const plain = http.createServer(() => {});
const secure = https.createServer(() => {});
console.log(JSON.stringify({
  http: { requestTimeout: plain.requestTimeout, headersTimeout: plain.headersTimeout },
  https: { requestTimeout: secure.requestTimeout, headersTimeout: secure.headersTimeout },
}));
`;

async function node(script: string, preload: boolean): Promise<Record<string, unknown>> {
  const args = [...(preload ? ['--require', PRELOAD] : []), '-e', script];
  const { stdout } = await run(process.execPath, args, {
    env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test' },
    timeout: 20_000,
  });
  return JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as Record<string, unknown>;
}

describe('requestTimeout do servidor web (docker/http-timeouts.cjs)', () => {
  it('sem o preload, o Node corta com 408 o envio que continua chegando depois do requestTimeout (o problema que o preload resolve)', async () => {
    const result = await node(SLOW_UPLOAD, false);
    expect(result).toMatchObject({ requestTimeout: 1500, headersTimeout: 1000, status: 408 });
    expect(result.ms).toBeLessThan(2_900);
  });

  it('com o preload, o mesmo envio lento chega inteiro (200 com os 30 KB); o headersTimeout continua', async () => {
    const result = await node(SLOW_UPLOAD, true);
    expect(result).toMatchObject({
      requestTimeout: 0,
      headersTimeout: 1000,
      status: 200,
      body: String(30 * 1024),
    });
    expect(result.ms).toBeGreaterThanOrEqual(2_900);
  });

  it('servidor criado sem opções (como o do Next): 300 s sem o preload; 0 com ele, para http e https, e os 60 s de cabeçalhos ficam', async () => {
    expect(await node(DEFAULTS, false)).toEqual({
      http: { requestTimeout: 300_000, headersTimeout: 60_000 },
      https: { requestTimeout: 300_000, headersTimeout: 60_000 },
    });
    expect(await node(DEFAULTS, true)).toEqual({
      http: { requestTimeout: 0, headersTimeout: 60_000 },
      https: { requestTimeout: 0, headersTimeout: 60_000 },
    });
  });

  it('o Next standalone cria o servidor por http.createServer (o embrulho do preload pega) e a imagem carrega o preload no web', () => {
    const startServer = readFileSync(
      path.join(root, 'node_modules', 'next', 'dist', 'server', 'lib', 'start-server.js'),
      'utf8',
    );
    expect(startServer).toMatch(/_http\.default\.createServer\(/);
    expect(startServer).not.toMatch(/requestTimeout/);

    const dockerfile = readFileSync(path.join(root, 'Dockerfile'), 'utf8');
    const copied = /^COPY\s+(?:--\S+\s+)*docker\/http-timeouts\.cjs\s+(\S+)$/m.exec(
      dockerfile,
    )?.[1];
    expect(copied, 'o Dockerfile copia o preload para a imagem').toBeDefined();
    const required = /NODE_OPTIONS="--require (\S+)"/.exec(dockerfile)?.[1];
    expect(required, 'o Dockerfile carrega o preload por NODE_OPTIONS').toBe(copied);
    // O compose não troca o NODE_OPTIONS da imagem (o web ficaria sem o preload).
    expect(readFileSync(path.join(root, 'docker-compose.yml'), 'utf8')).not.toMatch(/NODE_OPTIONS/);
  });
});
