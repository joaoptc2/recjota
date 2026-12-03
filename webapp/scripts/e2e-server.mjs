// Sobe o build de produção para os testes e2e do mesmo jeito que a imagem
// Docker: o servidor standalone (.next/standalone/server.js) com public/ e
// .next/static ao lado. Assim o e2e também prova que o bundle standalone
// (pacotes externos, proxy.ts) funciona. Precisa de `npm run build` antes.
// Sobe também o worker (tsx), para as miniaturas das mídias enviadas.
import { spawn } from 'node:child_process';
import { cpSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const standalone = `${root}.next/standalone`;

if (!existsSync(`${standalone}/server.js`)) {
  console.error('Build não encontrado: rode `npm run build` antes de `npm run e2e`.');
  process.exit(1);
}

cpSync(`${root}public`, `${standalone}/public`, { recursive: true });
cpSync(`${root}.next/static`, `${standalone}/.next/static`, { recursive: true });

const child = spawn(process.execPath, [`${standalone}/server.js`], {
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'production',
    // Como no Dockerfile. Em máquina com IPv6, E2E_HOSTNAME=:: atende os dois.
    HOSTNAME: process.env.E2E_HOSTNAME ?? '0.0.0.0',
    PORT: process.env.PORT ?? '3100',
  },
});

// O worker (processo separado, como o serviço `worker` do compose) com o
// mesmo banco, Redis e STORAGE_PATH: gera as miniaturas das mídias enviadas
// no e2e. E2E_WORKER=0 desliga (as mídias ficam "Processando…").
const worker =
  process.env.E2E_WORKER === '0'
    ? null
    : spawn(
        `${root}node_modules/.bin/tsx`,
        ['--import', './scripts/server-only-hook.mjs', 'src/worker/main.ts'],
        { stdio: 'inherit', cwd: root, env: { ...process.env, NODE_ENV: 'production' } },
      );

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    worker?.kill(signal);
    child.kill(signal);
  });
}
worker?.on('exit', (code) => {
  if (code !== 0 && code !== null) {
    console.error(`O worker do e2e saiu com o código ${code}.`);
  }
});
child.on('exit', (code, signal) => {
  worker?.kill('SIGTERM');
  process.exit(code ?? (signal ? 1 : 0));
});
