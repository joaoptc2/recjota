import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Divergência de TELAS-427 (ARQUITETURA §16): no Laravel, `required`, `type="email"` e
 * `maxlength` deixam o navegador barrar o envio com a mensagem dele, no idioma do navegador. Aqui
 * todo formulário com campo de texto leva `noValidate`, e quem responde é o servidor, em pt-BR,
 * no campo ("Informe seu e-mail.", "Informe um e-mail válido."...). O `maxLength` continua (só
 * impede de digitar além do limite; `tests/unit/ui/form-limits.test.tsx`).
 *
 * Leitura do código-fonte: cada `<form` de `src/` (fora de comentário) e o corpo até o
 * `</form>`; o formulário cujo corpo tem campo de texto (`<Input` que não é busca, oculto,
 * caixa ou arquivo; `<Textarea`; `<textarea`) precisa ter `noValidate` na abertura.
 */

const root = fileURLToPath(new URL('../../../', import.meta.url));
const srcDir = path.join(root, 'src');

function listTsx(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return listTsx(full);
    }
    return entry.name.endsWith('.tsx') ? [full] : [];
  });
}

/** Fim da tag de abertura JSX que começa em `start` (pula `{...}` e textos entre aspas). */
function openingTagEnd(source: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
    } else if (char === '{') {
      depth++;
    } else if (char === '}') {
      depth--;
    } else if (char === '>' && depth === 0) {
      return i;
    }
  }
  return source.length;
}

interface FormTag {
  where: string;
  tag: string;
  hasTextField: boolean;
}

const NON_TEXT_TYPE = /\btype="(?:search|hidden|checkbox|radio|file|submit|button)"/;

/** Campos de texto no corpo do formulário. */
function hasTextField(body: string): boolean {
  for (const match of body.matchAll(/<(Input|input|Textarea|textarea)\b/g)) {
    const name = match[1] ?? '';
    if (name === 'Textarea' || name === 'textarea') {
      return true;
    }
    const tag = body.slice(match.index, openingTagEnd(body, match.index) + 1);
    if (!NON_TEXT_TYPE.test(tag)) {
      return true;
    }
  }
  return false;
}

/** Cada `<form` do arquivo, fora de linhas de comentário. */
function formsOf(file: string, source: string): FormTag[] {
  const forms: FormTag[] = [];
  for (const match of source.matchAll(/<form\b/g)) {
    const lineStart = source.lastIndexOf('\n', match.index) + 1;
    const line = source.slice(lineStart, match.index).trim();
    if (line.startsWith('*') || line.startsWith('//') || line.startsWith('/*')) {
      continue;
    }
    const end = openingTagEnd(source, match.index);
    const close = source.indexOf('</form>', end);
    const body = source.slice(end, close === -1 ? source.length : close);
    const lineNumber = source.slice(0, match.index).split('\n').length;
    forms.push({
      where: `${path.relative(root, file)}:${lineNumber}`,
      tag: source.slice(match.index, end + 1),
      hasTextField: hasTextField(body),
    });
  }
  return forms;
}

function withoutNoValidate(forms: FormTag[]): string[] {
  return forms
    .filter((form) => form.hasTextField && !/\bnoValidate\b/.test(form.tag))
    .map((form) => form.where);
}

describe('validação do navegador desligada nos formulários com campo de texto (TELAS-427)', () => {
  it('todo <form> de src/ com campo de texto tem noValidate: quem responde é o servidor, em pt-BR, no campo', () => {
    const forms = listTsx(srcDir).flatMap((file) => formsOf(file, readFileSync(file, 'utf8')));
    // Piso só para provar que a leitura acha os formulários (login, recuperar e nova senha,
    // aceite de convite, primeiro acesso, cliente, configuração, branding, convite, tarefa,
    // campanha, briefing, evento, composer, pasta, reagendar, comentário, link mágico, LGPD).
    expect(forms.filter((form) => form.hasTextField).length).toBeGreaterThanOrEqual(18);
    expect(withoutNoValidate(forms)).toEqual([]);
  });

  it('a leitura pega o formulário sem noValidate e ignora busca, campos ocultos e comentários', () => {
    const source = [
      '/**',
      ' * <form action={x}> num comentário não conta',
      ' */',
      'export function A() {',
      '  return (',
      '    <form action={(data) => (data ? 1 : 2) > 0} className="a">',
      '      <Input id="nome" name="nome" />',
      '    </form>',
      '  );',
      '}',
      'export function B() {',
      '  return (',
      '    <form action={act} noValidate>',
      '      <Textarea name="texto" />',
      '    </form>',
      '  );',
      '}',
      'export function C() {',
      '  return (',
      '    <form role="search">',
      '      <input type="hidden" name="cliente" value="x" />',
      '      <Input type="search" name="busca" onChange={(e) => go(e.target.value)} />',
      '    </form>',
      '  );',
      '}',
      'export function D() {',
      '  return (',
      '    <form action={act}>',
      '      <textarea name="nota" />',
      '    </form>',
      '  );',
      '}',
    ].join('\n');
    const forms = formsOf(path.join(root, 'src/montado.tsx'), source);
    expect(forms.map((form) => form.hasTextField)).toEqual([true, true, false, true]);
    expect(withoutNoValidate(forms)).toEqual(['src/montado.tsx:6', 'src/montado.tsx:28']);
  });
});
