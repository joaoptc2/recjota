import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Cobertura da regra "Título da aba no 403/404" (ARQUITETURA, seção 15, A9 e
 * B-26), no estilo do `policy-coverage.test.ts`: toda página que pode negar
 * acesso pela própria leitura (`withPageErrors`, `forbidden()`, `notFound()`)
 * tem `generateMetadata` e nunca `export const metadata`. Com o título fixo,
 * o HTML do 403/404 saía certo, mas o título da página chegava no payload do
 * React e trocava a aba depois da hidratação ("Post — Agência Demo" no 403).
 * Nas áreas logadas (`/painel`, `/portal`), o `generateMetadata` passa pelo
 * `titleOrHttpInterrupt` (o 403 vira o título da página de acesso negado; o
 * 404 sai pelo `notFound()`, com o título do `not-found.tsx`).
 */

const ROOT = join(__dirname, '..', '..', '..');

function pages(): Array<{ path: string; code: string }> {
  const found: Array<{ path: string; code: string }> = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name === 'page.tsx') {
        const path = relative(ROOT, full).replaceAll('\\', '/');
        found.push({ path, code: readFileSync(full, 'utf8') });
      }
    }
  };
  walk(join(ROOT, 'src/app'));
  return found;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

const DENIES = /\bwithPageErrors\(|\bforbidden\(\)|\bnotFound\(\)/;
const STATIC_METADATA = /export\s+const\s+metadata\b/;
const GENERATED_METADATA = /export\s+async\s+function\s+generateMetadata\b/;

/** Problemas de uma página (vazio = conforme a regra). */
function metadataProblems(path: string, source: string): string[] {
  const code = stripComments(source);
  if (!DENIES.test(code)) {
    return [];
  }
  const problems: string[] = [];
  if (STATIC_METADATA.test(code)) {
    problems.push(
      `${path}: nega acesso e tem \`export const metadata\` (título fixo na aba do 403/404)`,
    );
  }
  if (!GENERATED_METADATA.test(code)) {
    problems.push(`${path}: nega acesso e não tem \`generateMetadata\``);
  }
  const loggedArea = /^src\/app\/(painel|portal)\//.test(path);
  if (loggedArea && !/\btitleOrHttpInterrupt\(/.test(code)) {
    problems.push(`${path}: o \`generateMetadata\` não passa pelo \`titleOrHttpInterrupt\``);
  }
  return problems;
}

describe('título da aba nas páginas que negam acesso (B-26)', () => {
  it('toda página que nega tem generateMetadata com titleOrHttpInterrupt, nunca metadata fixo', () => {
    const all = pages();
    expect(all.length).toBeGreaterThan(20);
    const problems = all.flatMap(({ path, code }) => metadataProblems(path, code));
    expect(problems).toEqual([]);
  });

  it('o varredor acusa o metadata fixo e a falta do titleOrHttpInterrupt', () => {
    const page = `
      export const metadata: Metadata = { title: 'Post' };
      export default async function Page() {
        const post = await withPageErrors(() => getPost(ctx, ulid));
      }`;
    expect(metadataProblems('src/app/painel/posts/[ulid]/page.tsx', page)).toEqual([
      'src/app/painel/posts/[ulid]/page.tsx: nega acesso e tem `export const metadata` (título fixo na aba do 403/404)',
      'src/app/painel/posts/[ulid]/page.tsx: nega acesso e não tem `generateMetadata`',
      'src/app/painel/posts/[ulid]/page.tsx: o `generateMetadata` não passa pelo `titleOrHttpInterrupt`',
    ]);
    // Página que não nega (painel inicial) pode ter título fixo.
    expect(
      metadataProblems(
        'src/app/painel/page.tsx',
        "export const metadata: Metadata = { title: 'Painel' };",
      ),
    ).toEqual([]);
    // Fora das áreas logadas basta o generateMetadata (o 404 do primeiro acesso).
    expect(
      metadataProblems(
        'src/app/(publico)/primeiro-acesso/page.tsx',
        'export async function generateMetadata() { notFound(); }',
      ),
    ).toEqual([]);
    // Comentário não conta.
    expect(
      metadataProblems(
        'src/app/painel/x/page.tsx',
        "// withPageErrors(() => x)\nexport const metadata: Metadata = { title: 'X' };",
      ),
    ).toEqual([]);
  });
});
