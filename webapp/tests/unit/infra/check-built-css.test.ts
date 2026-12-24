import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compile, optimize } from '@tailwindcss/node';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * A checagem do CSS gerado pelo build (`scripts/check-built-css.mjs`, `npm run check:css`;
 * ARQUITETURA §15, "CSS do build"): reprova a imagem e o CI quando falta uma declaração essencial
 * de componente no CSS que vai para o navegador.
 *
 * As fixtures de tests/fixtures/css são o `body` e a `@layer components` de builds reais do Next:
 * - build-boa.css: a build certa;
 * - build-quebrada-btn-primary.css: a do achado VVV-04 (o `.btn-primary` escuro sem fundo);
 * - build-quebrada-btn-secondary.css: a de uma build da investigação em que o `.btn-secondary`
 *   escuro saiu sem borda (a mesma falha do minificador, na regra irmã).
 */

const root = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = path.join(root, 'scripts', 'check-built-css.mjs');
const FIXTURES = path.join(root, 'tests', 'fixtures', 'css');
const run = promisify(execFile);
const temps: string[] = [];

afterAll(() => {
  for (const dir of temps) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'check-built-css-'));
  temps.push(dir);
  return dir;
}

async function check(
  args: string[],
  cwd = root,
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [SCRIPT, ...args], { cwd });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failed.code ?? -1, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' };
  }
}

const fixture = (name: string) => path.join(FIXTURES, name);
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

describe('checagem do CSS do build (scripts/check-built-css.mjs)', () => {
  it('aceita o CSS de uma build boa: as declarações essenciais dos componentes nos temas claro e escuro', async () => {
    const result = await check([fixture('build-boa.css')]);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('CSS do build conferido');
    expect(result.stdout).toContain('nos temas claro e escuro');
  });

  it('recusa a build do achado VVV-04 (o .btn-primary escuro sem fundo) dizendo o que faltou e o que fazer', async () => {
    const result = await check([fixture('build-quebrada-btn-primary.css')]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    const lines = result.stderr.trim().split('\n');
    expect(lines[0]).toBe(
      'O CSS gerado pelo build está incompleto: faltam declarações essenciais dos componentes.',
    );
    // Só o que faltou de verdade: uma linha de problema.
    expect(lines.filter((line) => line.startsWith('  - '))).toEqual([
      '  - botão primário (.btn-primary), tema escuro: `background-color: var(--color-slate-50)` em `.btn-primary:where(.dark,.dark *)` (não encontrado).',
    ]);
    expect(result.stderr).toContain(
      'O que fazer: rode o build de novo (npm run build, ou docker compose build na VPS). Se persistir,',
    );
    expect(result.stderr).toContain('docs/ARQUITETURA.md §15, "CSS do build"');
  });

  it('recusa a build em que o .btn-secondary escuro saiu sem borda (a mesma falha, na regra irmã)', async () => {
    const result = await check([fixture('build-quebrada-btn-secondary.css')]);
    expect(result.code).toBe(1);
    expect(result.stderr.split('\n').filter((line) => line.startsWith('  - '))).toEqual([
      '  - botão secundário (.btn-secondary), tema escuro: `border-color: var(--color-slate-700)` em `.btn-secondary:where(.dark,.dark *)` (não encontrado).',
    ]);
  });

  it('recusa valor trocado (a cor mudou sem atualizar a lista) e regra apagada no hover', async () => {
    const good = readFileSync(fixture('build-boa.css'), 'utf8');
    const dir = tempDir();
    const changed = good.replace(
      '.btn-primary:where(.dark,.dark *){background-color:var(--color-slate-50)',
      '.btn-primary:where(.dark,.dark *){background-color:var(--color-slate-950)',
    );
    expect(changed).not.toBe(good);
    writeFileSync(path.join(dir, 'trocada.css'), changed);
    const swapped = await check([path.join(dir, 'trocada.css')]);
    expect(swapped.code).toBe(1);
    expect(swapped.stderr).toContain(
      '`background-color: var(--color-slate-50)` em `.btn-primary:where(.dark,.dark *)` (valor diferente: `var(--color-slate-950)`)',
    );

    const noHover = good.replace(
      '@media (hover:hover){.btn-primary:where(.dark,.dark *):hover{background-color:var(--color-slate-200)}}',
      '',
    );
    expect(noHover).not.toBe(good);
    writeFileSync(path.join(dir, 'sem-hover.css'), noHover);
    const hover = await check([path.join(dir, 'sem-hover.css')]);
    expect(hover.code).toBe(1);
    expect(hover.stderr).toContain(
      'tema escuro, com o mouse em cima: `background-color: var(--color-slate-200)` em `.btn-primary:where(.dark,.dark *):hover` dentro de `@media (hover:hover)` (não encontrado).',
    );
  });

  it('chamado por um caminho com symlink, confere do mesmo jeito (não sai com 0 sem conferir)', async () => {
    const dir = tempDir();
    const link = path.join(dir, 'webapp-link');
    symlinkSync(root, link, 'dir');
    const result = await run(process.execPath, [
      path.join(link, 'scripts', 'check-built-css.mjs'),
      fixture('build-quebrada-btn-primary.css'),
    ]).then(
      () => ({ code: 0, stderr: '' }),
      (error: { code?: number; stderr?: string }) => ({
        code: error.code ?? -1,
        stderr: error.stderr ?? '',
      }),
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('O CSS gerado pelo build está incompleto');
  });

  it('sem argumento lê .next/static (onde o build do Next grava o CSS); sem CSS nenhum, sai com 2 e manda rodar o build', async () => {
    const dir = tempDir();
    const empty = await check([], dir);
    expect(empty.code).toBe(2);
    expect(empty.stderr).toContain(
      'Nenhum arquivo .css encontrado em .next/static. O que fazer: rode npm run build antes desta checagem',
    );

    mkdirSync(path.join(dir, '.next', 'static', 'chunks'), { recursive: true });
    writeFileSync(
      path.join(dir, '.next', 'static', 'chunks', 'a.css'),
      readFileSync(fixture('build-boa.css'), 'utf8'),
    );
    const built = await check([], dir);
    expect(built.code).toBe(0);
    expect(built.stdout).toContain('(1 arquivo(s) .css)');
  });

  it('o src/app/globals.css de hoje, compilado e minificado pelo Tailwind como no build de produção, passa na checagem (a lista acompanha as cores do globals.css)', async () => {
    const cssPath = path.join(root, 'src', 'app', 'globals.css');
    const compiler = await compile(readFileSync(cssPath, 'utf8'), {
      base: path.dirname(cssPath),
      from: cssPath,
      onDependency: () => {},
    });
    const built = optimize(compiler.build([]), { minify: true }).code;
    const dir = tempDir();
    writeFileSync(path.join(dir, 'globals.css'), built);
    const result = await check([path.join(dir, 'globals.css')]);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
  });

  it('roda no npm (check:css), no Dockerfile logo depois do build do Next (antes do worker e da imagem) e no CI depois do build', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['check:css']).toBe('node scripts/check-built-css.mjs');

    const dockerfile = read('Dockerfile');
    expect(dockerfile).toMatch(/RUN npm run build && npm run check:css && npm run worker:build/);

    const workflow = readFileSync(
      path.join(root, '..', '.github', 'workflows', 'webapp.yml'),
      'utf8',
    );
    const build = workflow.indexOf('run: npm run build\n');
    const checkCss = workflow.indexOf('run: npm run check:css\n');
    const e2e = workflow.indexOf('- name: E2E');
    expect(build).toBeGreaterThan(0);
    expect(checkCss).toBeGreaterThan(build);
    expect(checkCss).toBeLessThan(e2e);
  });
});
