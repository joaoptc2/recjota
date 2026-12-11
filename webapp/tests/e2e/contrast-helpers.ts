import type { Locator } from '@playwright/test';

/**
 * Contraste (WCAG) do texto de um elemento — ou do `::placeholder` dele —
 * com o que fica atrás: o primeiro fundo opaco de um ancestral, com os fundos
 * semitransparentes do caminho (o `dark:bg-slate-500/10` de um selo) e o alfa
 * da própria cor do texto compostos por cima, como o navegador pinta. As
 * cores do Tailwind 4 chegam em `oklch()`: o canvas as converte para sRGB
 * (o `contrastRatio` do calendario.spec.ts usa o mesmo caminho, sem a
 * composição dos fundos semitransparentes).
 */
export async function textContrast(
  locator: Locator,
  pseudo: '::placeholder' | null = null,
): Promise<number> {
  return paintContrast(locator, { pseudo, property: 'color' });
}

/**
 * Contraste (WCAG 1.4.11, objeto gráfico) do traço de um elemento SVG — o `stroke` calculado,
 * que já resolve classes e variáveis CSS do tema — com o fundo atrás dele, pela mesma composição
 * do `textContrast`.
 */
export async function strokeContrast(locator: Locator): Promise<number> {
  return paintContrast(locator, { pseudo: null, property: 'stroke' });
}

async function paintContrast(
  locator: Locator,
  options: { pseudo: '::placeholder' | null; property: 'color' | 'stroke' },
): Promise<number> {
  return locator.evaluate((element, { pseudo: pseudoElement, property }) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context === null) {
      throw new Error('sem canvas');
    }
    const parse = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = '#000';
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
      return { r, g, b, a };
    };
    // Do elemento até o primeiro fundo opaco, guardando os semitransparentes do caminho.
    const layers: string[] = [];
    let base = 'rgb(255, 255, 255)';
    for (let node: Element | null = element; node !== null; node = node.parentElement) {
      const color = getComputedStyle(node).backgroundColor;
      const { a } = parse(color);
      if (a === 255) {
        base = color;
        break;
      }
      if (a > 0) {
        layers.unshift(color);
      }
    }
    const style = getComputedStyle(element, pseudoElement);
    const textColor = property === 'stroke' ? style.stroke : style.color;
    // Pinta o fundo opaco, os semitransparentes por cima (de fora para dentro) e lê o resultado;
    // depois o texto, também com o alfa dele, por cima do fundo composto.
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = base;
    context.fillRect(0, 0, 1, 1);
    for (const layer of layers) {
      context.fillStyle = layer;
      context.fillRect(0, 0, 1, 1);
    }
    const [br = 0, bg = 0, bb = 0] = context.getImageData(0, 0, 1, 1).data;
    context.fillStyle = textColor;
    context.fillRect(0, 0, 1, 1);
    const [tr = 0, tg = 0, tb = 0] = context.getImageData(0, 0, 1, 1).data;
    const luminance = (r: number, g: number, b: number) => {
      const channel = (value: number) => {
        const s = value / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const text = luminance(tr, tg, tb);
    const back = luminance(br, bg, bb);
    return (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05);
  }, options);
}
