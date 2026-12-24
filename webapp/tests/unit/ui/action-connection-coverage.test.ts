import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Cobertura da regra "Sem conexão nos formulários" (ARQUITETURA, seção 15),
 * no estilo do `policy-coverage.test.ts`: nenhum componente cliente chama uma
 * Server Action sem a borda de conexão. Sem ela, a falha de comunicação (sem
 * rede, ou o 502 do proxy no deploy) leva a tela inteira ao "Erro 500 … O
 * ocorrido foi registrado", com o texto digitado perdido e o foco no
 * `<body>` (B-19, B-21).
 *
 * As regras, conferidas no código-fonte (sem comentários):
 *
 * 1. `useActionState(` só aparece em `action-connection.tsx`: os formulários
 *    usam `useConnectedActionState` (Server Action direto no `action`, dentro
 *    de `withActionConnection`) ou `useFallbackActionState` (formulário que já
 *    depende de JavaScript). Exceção registrada: as telas do link mágico, que
 *    trocam o formulário pelo aviso com "Tentar de novo" (`ConnectionBoundary`,
 *    seção 21).
 * 2. Quem chama `useConnectedActionState` está dentro da borda
 *    (`withActionConnection` ou `ActionConnectionBoundary`).
 * 3. Toda Server Action importada de `@/app/_actions/` é usada só por um
 *    caminho protegido: dentro de `callActionSafely(() => …)`, como argumento
 *    de `useConnectedActionState`/`useFallbackActionState`, ou como `action`
 *    de um `ActionButton`. Chamada solta, apelido (`const fn = acao`) ou
 *    `<form action={acao}>` sem `useActionState` falham aqui.
 */

const ROOT = join(__dirname, '..', '..', '..');
const SOURCES = ['src/components', 'src/app'];

/** Arquivos do cliente: tudo de `src/components` e o que tem `'use client'` em `src/app`. */
function clientFiles(): Array<{ path: string; code: string }> {
  const found: Array<{ path: string; code: string }> = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.tsx?$/.test(entry.name)) {
        const source = readFileSync(full, 'utf8');
        const path = relative(ROOT, full).replaceAll('\\', '/');
        if (path.startsWith('src/components/') || /^\s*['"]use client['"]/.test(source)) {
          found.push({ path, code: stripComments(source) });
        }
      }
    }
  };
  for (const source of SOURCES) {
    walk(join(ROOT, source));
  }
  return found;
}

/** Tira comentários de bloco e de linha (mantendo as quebras, para as linhas baterem). */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

const WRAPPER_FILE = 'src/components/feedback/action-connection.tsx';

/** Telas que tratam a queda de outro jeito, com o motivo. */
const OWN_CONNECTION_BOUNDARY: Record<string, string> = {
  'src/components/approvals/magic-link-post.tsx':
    'link mágico: a decisão pode ter chegado e a tela não relê; o formulário dá lugar ao aviso com "Tentar de novo" (ConnectionBoundary, seção 21)',
  'src/components/approvals/magic-link-batch.tsx':
    'link mágico de lote: idem (ConnectionBoundary, seção 21)',
};

function lineOf(code: string, index: number): number {
  return code.slice(0, index).split('\n').length;
}

/** Nomes (valores, não tipos) importados de `@/app/_actions/...`. */
function serverActionImports(code: string): Array<{ name: string; start: number; end: number }> {
  const imports: Array<{ name: string; start: number; end: number }> = [];
  for (const match of code.matchAll(/import\s*\{([^}]*)\}\s*from\s*'@\/app\/_actions\/[^']+'/g)) {
    if (/^import\s+type\b/.test(match[0])) {
      continue;
    }
    for (const raw of (match[1] ?? '').split(',')) {
      const spec = raw.trim();
      if (spec === '' || spec.startsWith('type ')) {
        continue;
      }
      const name = spec
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      if (name !== undefined) {
        imports.push({ name, start: match.index, end: match.index + match[0].length });
      }
    }
  }
  return imports;
}

/** O uso da Server Action na posição `index` passa por um caminho protegido? */
function isProtectedUse(code: string, index: number): boolean {
  const before = code.slice(Math.max(0, index - 200), index).replace(/\s+/g, ' ');
  if (/\btypeof\s*$/.test(before)) {
    return true;
  }
  // Direto na função de `callActionSafely` (também num ternário entre duas ações).
  if (
    /callActionSafely(<[^()]*>)?\(\s*(async\s*)?\(\)\s*=>\s*(\(\s*)?([^()?:]*\?\s*([\w.]+\([^()]*\)\s*:\s*)?)?(await\s+)?$/.test(
      before,
    )
  ) {
    return true;
  }
  if (/use(Connected|Fallback)ActionState(<[^()]*>)?\(\s*(connection\s*,\s*)?$/.test(before)) {
    return true;
  }
  const tagStart = before.lastIndexOf('<');
  return tagStart >= 0 && /^<ActionButton\b[^<>]*\baction=\{\s*$/.test(before.slice(tagStart));
}

describe('borda de conexão nas Server Actions dos componentes (seção 15)', () => {
  const files = clientFiles();

  it('a varredura enxerga os componentes que chamam Server Actions', () => {
    const paths = files.map((file) => file.path);
    expect(paths).toContain('src/components/clients/client-form.tsx');
    expect(paths).toContain('src/components/media/folder-bar.tsx');
    expect(paths).toContain(WRAPPER_FILE);
  });

  it('useActionState só no wrapper (formulários usam useConnectedActionState/useFallbackActionState)', () => {
    const offenders: string[] = [];
    for (const { path, code } of files) {
      if (path === WRAPPER_FILE) {
        continue;
      }
      for (const match of code.matchAll(/\buseActionState\s*(<[^()]*>)?\(/g)) {
        const reason = OWN_CONNECTION_BOUNDARY[path];
        if (reason !== undefined && /<ConnectionBoundary\b/.test(code)) {
          continue;
        }
        offenders.push(`${path}:${lineOf(code, match.index)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('as exceções do link mágico continuam com a própria borda (ConnectionBoundary)', () => {
    for (const path of Object.keys(OWN_CONNECTION_BOUNDARY)) {
      const file = files.find((candidate) => candidate.path === path);
      expect(file, path).toBeDefined();
      expect(file?.code ?? '', path).toMatch(/<ConnectionBoundary\b/);
    }
  });

  it('quem usa useConnectedActionState está dentro da borda (withActionConnection)', () => {
    const offenders = files
      .filter(({ path, code }) => path !== WRAPPER_FILE && /\buseConnectedActionState\b/.test(code))
      .filter(({ code }) => !/\bwithActionConnection\(|<ActionConnectionBoundary\b/.test(code))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it('Server Action importada só por caminho protegido (callActionSafely, os hooks ou ActionButton)', () => {
    const offenders: string[] = [];
    for (const { path, code } of files) {
      for (const { name, start, end } of serverActionImports(code)) {
        for (const use of code.matchAll(new RegExp(`\\b${name}\\b`, 'g'))) {
          if (use.index >= start && use.index < end) {
            continue;
          }
          if (!isProtectedUse(code, use.index)) {
            offenders.push(`${path}:${lineOf(code, use.index)} ${name}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('isProtectedUse (a própria varredura)', () => {
  it('aceita os caminhos protegidos e recusa a chamada solta', () => {
    const at = (code: string, name: string) => isProtectedUse(code, code.indexOf(name));
    expect(at('await callActionSafely(() => excluirPasta(u), M)', 'excluirPasta')).toBe(true);
    const ternary = "callActionSafely(() => (kind === 'send' ? enviar(d) : decidir(d)), M)";
    expect(at(ternary, 'enviar')).toBe(true);
    expect(at(ternary, 'decidir')).toBe(true);
    expect(at('useConnectedActionState(connection, comentar, null)', 'comentar')).toBe(true);
    expect(at('useFallbackActionState<S, FormData>(salvar, null, M)', 'salvar')).toBe(true);
    expect(at('<ActionButton\n  action={revogar.bind(null, u)}', 'revogar')).toBe(true);
    expect(at('type T = Awaited<ReturnType<typeof decidir>>', 'decidir')).toBe(true);
    expect(at('const result = await excluirPasta(u);', 'excluirPasta')).toBe(false);
    expect(at('const submit = criarPasta;', 'criarPasta')).toBe(false);
    expect(at('<form action={sair}>', 'sair')).toBe(false);
    expect(at('<Button action={revogar}>', 'revogar')).toBe(false);
  });
});
