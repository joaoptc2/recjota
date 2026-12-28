import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * O `playwright-core` (PDF pelo Chromium) só pode ser carregado na hora de gerar o PDF, pelo
 * `import()` de `src/server/modules/reports/pdf.ts`. Um import estático em qualquer arquivo que o
 * servidor web alcance (por exemplo `retryFailedJob` → `commercial/pdf-job` → `documents/render` →
 * `reports/pdf`) avalia o pacote ao carregar a página, e ele lê o próprio `browsers.json`, que o
 * rastreamento do standalone não copia: a página de Configurações caía em erro na imagem Docker
 * (e nos 37 testes e2e que passam por ela).
 */
const SRC = path.resolve(__dirname, '../../../src');
const LAZY_LOADER = path.join('server', 'modules', 'reports', 'pdf.ts');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(full);
    }
    return /\.(ts|tsx|mts|cts)$/.test(entry.name) ? [full] : [];
  });
}

/** `import ... from 'playwright-core'` ou `export ... from` sem `type` (o que o bundle avalia). */
const STATIC_VALUE_IMPORT =
  /^\s*(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s*['"]playwright-core(?:\/[^'"]*)?['"]/m;
const BARE_IMPORT = /^\s*import\s*['"]playwright-core(?:\/[^'"]*)?['"]/m;
const DYNAMIC_IMPORT = /\bimport\(\s*['"]playwright-core(?:\/[^'"]*)?['"]\s*\)/;
const REQUIRE = /\brequire\(\s*['"]playwright-core(?:\/[^'"]*)?['"]\s*\)/;

describe('playwright-core só é carregado ao gerar o PDF', () => {
  const files = sourceFiles(SRC).map((file) => ({
    relative: path.relative(SRC, file),
    text: readFileSync(file, 'utf8'),
  }));

  it('nenhum arquivo de src importa o pacote como valor (só `import type`)', () => {
    const offenders = files
      .filter(({ text }) => STATIC_VALUE_IMPORT.test(text) || BARE_IMPORT.test(text))
      .map(({ relative }) => relative);
    expect(offenders).toEqual([]);
  });

  it('o único carregamento em tempo de execução é o import() do renderizador', () => {
    const loaders = files
      .filter(({ text }) => DYNAMIC_IMPORT.test(text) || REQUIRE.test(text))
      .map(({ relative }) => relative);
    expect(loaders).toEqual([LAZY_LOADER]);
  });

  it('a checagem pega o import estático que derrubou a página (prova da regra)', () => {
    expect(
      STATIC_VALUE_IMPORT.test("import { type Browser, chromium } from 'playwright-core';"),
    ).toBe(true);
    expect(STATIC_VALUE_IMPORT.test("import type { Browser } from 'playwright-core';")).toBe(false);
    expect(STATIC_VALUE_IMPORT.test("export { chromium } from 'playwright-core';")).toBe(true);
    expect(BARE_IMPORT.test("import 'playwright-core';")).toBe(true);
  });
});
