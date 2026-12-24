// Sobe o build de produção para os testes e2e do mesmo jeito que a imagem
// Docker: o servidor standalone (.next/standalone/server.js) com public/ e
// .next/static ao lado, numa pasta FORA da árvore do projeto (na imagem ele
// roda de /app/web, sem node_modules acima). Dentro de webapp/ o Node acharia
// em webapp/node_modules qualquer pacote que o rastreamento do Next deixou
// fora do standalone, e o e2e passaria com a imagem quebrada (foi o caso do
// strtok3: todo envio de mídia dava ERR_MODULE_NOT_FOUND na imagem). Antes de
// subir, confere que todo import() dinâmico com nome de pacote nos chunks do
// servidor resolve a partir da cópia. Precisa de `npm run build` antes.
// Sobe também o worker (tsx), para as miniaturas das mídias enviadas.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertRuntimeImportsResolve } from './check-runtime-imports.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const standalone = path.join(root, '.next', 'standalone');
const port = process.env.PORT ?? '3100';

if (!existsSync(path.join(standalone, 'server.js'))) {
  console.error('Build não encontrado: rode `npm run build` antes de `npm run e2e`.');
  process.exit(1);
}

/** Pasta onde a cópia roda: como /app/web na imagem. */
const webDir = path.join(tmpdir(), `recjota-e2e-web-${port}`);

/**
 * Nenhuma pasta acima da cópia pode ter node_modules (nem ser o projeto):
 * senão um pacote faltando no standalone seria achado ali, como em webapp/.
 */
function assertIsolated(dir) {
  if (!path.relative(root, dir).startsWith('..')) {
    throw new Error(
      `A pasta do servidor do e2e (${dir}) fica dentro do projeto. Defina TMPDIR para uma pasta fora de ${root}.`,
    );
  }
  for (let current = path.dirname(dir); ; current = path.dirname(current)) {
    if (existsSync(path.join(current, 'node_modules'))) {
      throw new Error(
        `Há um node_modules em ${current}, acima da pasta do servidor do e2e (${dir}): ele esconderia pacote faltando no standalone. Defina TMPDIR para outra pasta.`,
      );
    }
    if (path.dirname(current) === current) {
      return;
    }
  }
}

try {
  assertIsolated(webDir);
  rmSync(webDir, { recursive: true, force: true });
  // verbatimSymlinks: os links de .next/node_modules (pacotes externos) são
  // relativos; sem isto o cp os reescreve apontando de volta para webapp/.
  cpSync(standalone, webDir, { recursive: true, verbatimSymlinks: true });
  cpSync(path.join(root, 'public'), path.join(webDir, 'public'), { recursive: true });
  cpSync(path.join(root, '.next', 'static'), path.join(webDir, '.next', 'static'), {
    recursive: true,
  });
  assertRuntimeImportsResolve(webDir);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

/**
 * Ambiente do servidor e do worker: o do webServer sem a conexão do dono, como o compose dá ao web
 * e ao worker (MIGRATION_DATABASE_URL vazia; só o serviço `migrate`, aqui o scripts/e2e-db.ts, a
 * recebe). Eles conectam só com o DATABASE_URL do papel do app (achado AUD-05).
 */
const appEnv = { ...process.env, MIGRATION_DATABASE_URL: '' };
if (process.env.MIGRATION_DATABASE_URL && process.env.DATABASE_URL) {
  const user = (value) => decodeURIComponent(new URL(value).username);
  if (user(process.env.MIGRATION_DATABASE_URL) === user(process.env.DATABASE_URL)) {
    console.error(
      'O servidor do e2e conectaria como o dono do banco: DATABASE_URL e MIGRATION_DATABASE_URL usam o mesmo usuário (tests/e2e/run-env.ts).',
    );
    process.exit(1);
  }
}

const child = spawn(process.execPath, [path.join(webDir, 'server.js')], {
  stdio: 'inherit',
  cwd: webDir,
  env: {
    ...appEnv,
    // Sem atalhos de resolução fora da pasta (como na imagem).
    NODE_PATH: '',
    NODE_ENV: 'production',
    // Como no Dockerfile. Em máquina com IPv6, E2E_HOSTNAME=:: atende os dois.
    HOSTNAME: process.env.E2E_HOSTNAME ?? '0.0.0.0',
    PORT: port,
  },
});

// O worker (processo separado, como o serviço `worker` do compose) com o
// mesmo banco, Redis e STORAGE_PATH: gera as miniaturas das mídias enviadas
// no e2e. E2E_WORKER=0 desliga (as mídias ficam "Processando…").
const worker =
  process.env.E2E_WORKER === '0'
    ? null
    : spawn(
        path.join(root, 'node_modules', '.bin', 'tsx'),
        ['--import', './scripts/server-only-hook.mjs', 'src/worker/main.ts'],
        { stdio: 'inherit', cwd: root, env: { ...appEnv, NODE_ENV: 'production' } },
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
  rmSync(webDir, { recursive: true, force: true });
  process.exit(code ?? (signal ? 1 : 0));
});
