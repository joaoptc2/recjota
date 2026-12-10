import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { imageFailed } from '@/components/ui/image-fallback';

/**
 * Reserva da imagem que não chega (T-01; ARQUITETURA §21, "Vídeo sem quadro
 * de capa"): a conferência da montagem e a regra de que todo `<img>` com
 * reserva pelo `onError` também confere na montagem (o erro que chega antes
 * da hidratação não dispara o `onError`). O comportamento no navegador está
 * no e2e `aprovacao.spec.ts`: "link mágico e lote com o derivado ausente no
 * disco…".
 */

describe('imageFailed', () => {
  it('imagem terminada sem pixels (404, resposta que não é imagem) é falha', () => {
    expect(imageFailed({ complete: true, naturalWidth: 0 })).toBe(true);
  });

  it('imagem carregada não é falha', () => {
    expect(imageFailed({ complete: true, naturalWidth: 400 })).toBe(false);
  });

  it('imagem ainda carregando ou `lazy` ainda não pedida (complete falso) não é falha', () => {
    expect(imageFailed({ complete: false, naturalWidth: 0 })).toBe(false);
  });
});

const ROOT = join(__dirname, '..', '..', '..');

function sourceFiles(dir: string): Array<{ path: string; code: string }> {
  const found: Array<{ path: string; code: string }> = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...sourceFiles(full));
    } else if (entry.name.endsWith('.tsx')) {
      found.push({
        path: relative(ROOT, full).replaceAll('\\', '/'),
        code: readFileSync(full, 'utf8'),
      });
    }
  }
  return found;
}

describe('cobertura: <img> com reserva pelo onError', () => {
  const files = [
    ...sourceFiles(join(ROOT, 'src/components')),
    ...sourceFiles(join(ROOT, 'src/app')),
  ];
  const tags = files.flatMap(({ path, code }) =>
    [...code.matchAll(/<img\b[\s\S]*?\/>/g)].map((match) => ({ path, tag: match[0] })),
  );

  it('a varredura acha os <img> (sanidade)', () => {
    expect(tags.length).toBeGreaterThan(5);
    expect(tags.filter(({ tag }) => tag.includes('onError')).length).toBeGreaterThanOrEqual(3);
  });

  it('todo <img> com onError também confere na montagem (ref do useImageFallback)', () => {
    const missing = tags
      .filter(({ tag }) => /\bonError=/.test(tag))
      .filter(({ tag }) => !/\bref=\{imgRef\}/.test(tag) || !/\bonError=\{onError\}/.test(tag))
      .map(({ path, tag }) => `${path}: ${tag.replace(/\s+/g, ' ').slice(0, 120)}`);
    expect(missing).toEqual([]);
  });
});
