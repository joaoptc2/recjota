import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { type AdminItemView, ItemsGrid } from '@/components/galleries/admin/items-grid';
import { highlightToggleName, highlightToggleText } from '@/shared/galleries-view';

/**
 * Grade da aba Fotos da agência (polimento da Fase 2): o botão de destaque diz o estado no texto —
 * "★ Destaque" com a foto destacada, "☆ Destacar" sem — e mantém o `aria-pressed`; antes o texto
 * era "★ Destaque" nos dois estados e só a cor mudava. O nome acessível contém o texto visível
 * (sem a estrela) e o nome do arquivo.
 */

vi.mock('@/app/_actions/galleries', () => ({
  destacarFoto: async () => ({ ok: true }),
  tirarDaGaleria: async () => ({ ok: true }),
}));

function item(highlighted: boolean, filename: string): AdminItemView {
  return {
    ulid: highlighted ? '01K000000000000000000000H1' : '01K000000000000000000000H0',
    number: highlighted ? 1 : 2,
    kind: 'photo',
    filename,
    highlighted,
    proofStatus: 'ready',
    stale: false,
    selected: false,
    released: false,
  };
}

/** O botão de destaque de uma foto (a tag de abertura e o texto). */
function highlightButton(html: string, filename: string): { tag: string; text: string } {
  const match = new RegExp(
    `(<button\\b[^>]*aria-label="(?:Destaque|Destacar): ${filename.replace('.', '\\.')}"[^>]*>)([\\s\\S]*?)</button>`,
  ).exec(html);
  if (match === null) {
    throw new Error(`botão de destaque de ${filename} não encontrado`);
  }
  return { tag: match[1] ?? '', text: (match[2] ?? '').replace(/<[^>]+>/g, '') };
}

describe('botão de destaque da grade da agência', () => {
  it('o texto segue o estado: "★ Destaque" ligado, "☆ Destacar" desligado; o nome acessível também', () => {
    expect(highlightToggleText(true)).toBe('★ Destaque');
    expect(highlightToggleText(false)).toBe('☆ Destacar');
    expect(highlightToggleName(true, 'IMG_0001.jpg')).toBe('Destaque: IMG_0001.jpg');
    expect(highlightToggleName(false, 'IMG_0002.jpg')).toBe('Destacar: IMG_0002.jpg');
  });

  it('na grade, cada foto mostra o texto do próprio estado, com aria-pressed e o nome do arquivo no nome acessível', () => {
    const html = renderToStaticMarkup(
      <ItemsGrid
        galleryUlid="01K0000000000000000000GAL1"
        items={[item(true, 'IMG_0001.jpg'), item(false, 'IMG_0002.jpg')]}
        canManage
        canRemove={false}
      />,
    );
    const on = highlightButton(html, 'IMG_0001.jpg');
    expect(on.tag).toContain('aria-pressed="true"');
    expect(on.tag).toContain('aria-label="Destaque: IMG_0001.jpg"');
    expect(on.text).toBe('★ Destaque');

    const off = highlightButton(html, 'IMG_0002.jpg');
    expect(off.tag).toContain('aria-pressed="false"');
    expect(off.tag).toContain('aria-label="Destacar: IMG_0002.jpg"');
    expect(off.text).toBe('☆ Destacar');
  });

  it('sem permissão de gerir, a grade não mostra o botão', () => {
    const html = renderToStaticMarkup(
      <ItemsGrid
        galleryUlid="01K0000000000000000000GAL1"
        items={[item(false, 'IMG_0002.jpg')]}
        canManage={false}
        canRemove={false}
      />,
    );
    expect(html).not.toContain('Destacar');
    expect(html).not.toContain('aria-pressed');
  });
});
