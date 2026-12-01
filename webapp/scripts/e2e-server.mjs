// Sobe o build de produção para os testes e2e do mesmo jeito que a imagem
// Docker: o servidor standalone (.next/standalone/server.js) com public/ e
// .next/static ao lado. Assim o e2e também prova que o bundle standalone
// (pacotes externos, proxy.ts) funciona. Precisa de `npm run build` antes.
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

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
