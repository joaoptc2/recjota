// Confere que todo import("pacote") literal nos chunks do servidor Next
// resolve a partir do próprio chunk. É o que o empacotador deixa para o Node
// resolver em tempo de execução (especificador com webpackIgnore, como o
// import('strtok3') do file-type), fora do rastreamento do standalone: se o
// pacote não foi copiado, a rota só quebra quando é chamada.
//
//   node scripts/check-runtime-imports.mjs <pasta do servidor standalone>
//
// Usado pelo e2e (scripts/e2e-server.mjs, na cópia fora da árvore do projeto)
// e pelo job docker do CI (dentro da imagem, em /app/web). Só módulos do Node.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full);
    } else if (entry.isFile() && full.endsWith('.js')) {
      yield full;
    }
  }
}

/** Lança com a lista do que falta; não faz nada se tudo resolve. */
export function assertRuntimeImportsResolve(serverDir) {
  const pattern = /\bimport\(\s*["']([^"'./][^"']*)["']\s*\)/g;
  const missing = [];
  let checked = 0;
  for (const file of walk(path.join(serverDir, '.next', 'server'))) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (isBuiltin(specifier)) {
        continue;
      }
      checked += 1;
      try {
        createRequire(file).resolve(specifier);
      } catch (error) {
        // Pacote presente, só sem a condição "require" no exports: o import()
        // do Node acha. Falta de verdade é MODULE_NOT_FOUND.
        if (error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
          missing.push(`${specifier} (em ${path.relative(serverDir, file)})`);
        }
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `O standalone não traz pacote que o servidor carrega em tempo de execução: ${[...new Set(missing)].join(', ')}. Inclua-o em outputFileTracingIncludes (next.config.ts) e rode npm run build de novo.`,
    );
  }
  return checked;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const serverDir = process.argv[2];
  if (!serverDir) {
    console.error('Uso: node scripts/check-runtime-imports.mjs <pasta do servidor standalone>');
    process.exit(2);
  }
  try {
    const checked = assertRuntimeImportsResolve(path.resolve(serverDir));
    console.log(`import() dinâmicos do servidor: ${checked} conferido(s), todos resolvem.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
