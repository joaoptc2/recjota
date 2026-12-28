import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { type LightboxItem, PhotoLightbox } from '@/components/galleries/viewer/photo-lightbox';

/**
 * A foto ampliada das galerias (polimento da Fase 2): os botões só com ícone (anterior, próxima,
 * fechar) levam `title` igual ao `aria-label`, como a convenção do MANUAL ("Botões só com ícone…
 * são descritos pelo ícone, com o nome que aparece ao parar o mouse sobre eles"). O portal do
 * Radix só monta no navegador: aqui ele vira um fragmento para o diálogo sair no HTML.
 */

vi.mock('@radix-ui/react-dialog', async () => {
  const actual =
    await vi.importActual<typeof import('@radix-ui/react-dialog')>('@radix-ui/react-dialog');
  return { ...actual, Portal: ({ children }: { children: ReactNode }) => children };
});

function item(number: number): LightboxItem {
  return {
    ulid: `01K00000000000000000000F0${number}`,
    number,
    kind: 'photo',
    filename: `IMG_000${number}.jpg`,
    gridUrl: null,
    proofUrl: `/galeria/abc/midia/${number}/prova`,
    highlighted: false,
    selected: false,
    suggestedByMe: false,
    suggestedBy: [],
    comments: [],
    released: false,
    downloadUrl: null,
    inSelection: false,
    mySuggestion: false,
  };
}

function render(index: number): string {
  return renderToStaticMarkup(
    <PhotoLightbox
      items={[item(1), item(2), item(3)]}
      index={index}
      total={3}
      toggle="select"
      canComment={false}
      pendingToggle={false}
      onIndexChange={() => undefined}
      onClose={() => undefined}
      onToggle={() => undefined}
      onComment={async () => null}
    />,
  );
}

/** Os botões (abertura da tag) que têm `aria-label`. */
function labelledButtons(html: string): Array<{ label: string; title: string | null }> {
  return [...html.matchAll(/<button\b[^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => tag.includes('aria-label="'))
    .map((tag) => ({
      label: /aria-label="([^"]*)"/.exec(tag)?.[1] ?? '',
      title: /\stitle="([^"]*)"/.exec(tag)?.[1] ?? null,
    }));
}

describe('foto ampliada (lightbox)', () => {
  it('anterior, próxima e fechar: só ícone, com title igual ao aria-label', () => {
    const html = render(1);
    expect(html).toContain('Foto 2 de 3');
    const buttons = labelledButtons(html);
    expect(buttons.map((button) => button.label).sort()).toEqual([
      'Fechar a foto',
      'Foto anterior',
      'Próxima foto',
    ]);
    for (const button of buttons) {
      expect(button.title, button.label).toBe(button.label);
    }
  });

  it('na primeira e na última foto a seta do fim fica desativada, com o mesmo nome e title', () => {
    for (const [index, disabled] of [
      [0, 'Foto anterior'],
      [2, 'Próxima foto'],
    ] as const) {
      const html = render(index);
      const tag = [...html.matchAll(/<button\b[^>]*>/g)]
        .map((match) => match[0])
        .find((candidate) => candidate.includes(`aria-label="${disabled}"`));
      expect(tag, disabled).toContain('disabled=""');
      expect(tag, disabled).toContain(`title="${disabled}"`);
    }
  });
});
