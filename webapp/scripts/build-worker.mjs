// Empacota o worker e os scripts de CLI para produção (dist/), sem tsx.
// Pacotes nativos ou que leem arquivos próprios em tempo de execução ficam
// fora do bundle (external) e são resolvidos do node_modules da imagem.
import { rm } from 'node:fs/promises';
import { build } from 'esbuild';

export const EXTERNAL_PACKAGES = [
  'sharp',
  '@node-rs/argon2',
  '@node-rs/bcrypt',
  'pg',
  'pg-native',
  'bullmq',
  'ioredis',
  'playwright-core',
  'pino',
  'thread-stream',
  'mysql2',
];

/** 'server-only' só faz sentido dentro do Next: no worker vira módulo vazio. */
const serverOnlyStub = {
  name: 'server-only-stub',
  setup(builder) {
    builder.onResolve({ filter: /^server-only$/ }, () => ({
      path: 'server-only',
      namespace: 'stub',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: 'export {}',
      loader: 'js',
    }));
  },
};

// WORKER_OUT_DIR: só para o teste de fumaça do bundle (tests/integration/cli/bundle.test.ts).
const outdir = process.env.WORKER_OUT_DIR || 'dist';

await rm(outdir, { recursive: true, force: true });

await build({
  entryPoints: {
    worker: 'src/worker/main.ts',
    migrate: 'scripts/migrate.ts',
    'create-owner': 'scripts/create-owner.ts',
    'import-laravel': 'scripts/import-laravel.ts',
    cli: 'scripts/cli.ts',
  },
  outdir,
  outExtension: { '.js': '.js' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  legalComments: 'none',
  tsconfig: 'tsconfig.json',
  external: EXTERNAL_PACKAGES,
  plugins: [serverOnlyStub],
  // Dependências CommonJS empacotadas em ESM ainda chamam require().
  banner: {
    js: "import { createRequire as __recjotaCreateRequire } from 'node:module'; const require = __recjotaCreateRequire(import.meta.url);",
  },
  logLevel: 'info',
});
