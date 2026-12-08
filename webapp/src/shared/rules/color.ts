/**
 * Cor de texto legível sobre a cor de um cliente (white-label do portal e
 * das telas do link). A cor do cliente é escolhida por ele (qualquer
 * `#RRGGBB`): a inicial em branco sobre um amarelo-claro ficava ilegível.
 * Aqui o texto é branco ou preto, o que der mais contraste pela fórmula da
 * WCAG 2.x (luminância relativa): qualquer cor dá pelo menos 4,5:1. Código
 * puro, testado em `tests/unit/shared/color.test.ts`.
 */

const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/**
 * As duas opções de texto. Preto puro (não o `slate-900` do tema): com ele, o
 * pior caso (um cinza médio, igualmente perto dos dois) ainda dá 4,58:1, acima
 * dos 4,5:1 da WCAG para texto normal; com o `#0F172A` o pior caso ficava em
 * 4,2:1.
 */
export const LIGHT_TEXT = '#FFFFFF';
export const DARK_TEXT = '#000000';

/** `#RGB`/`#RRGGBB` → [r, g, b] de 0 a 255, ou `null` se não for uma cor hexadecimal. */
export function parseHexColor(value: string): [number, number, number] | null {
  const match = HEX.exec(value.trim());
  if (match === null) {
    return null;
  }
  const hex = match[1] ?? '';
  const full =
    hex.length === 3
      ? hex
          .split('')
          .map((char) => char + char)
          .join('')
      : hex;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

function channel(value: number): number {
  const srgb = value / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

/** Luminância relativa (WCAG 2.x) de uma cor hexadecimal; cor inválida conta como preto. */
export function relativeLuminance(hex: string): number {
  const rgb = parseHexColor(hex) ?? [0, 0, 0];
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

/** Razão de contraste entre duas cores (de 1 a 21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [light, dark] = la >= lb ? [la, lb] : [lb, la];
  return (light + 0.05) / (dark + 0.05);
}

/** Texto (branco ou quase preto) com mais contraste sobre a cor de fundo. */
export function readableTextColor(background: string): string {
  return contrastRatio(background, LIGHT_TEXT) >= contrastRatio(background, DARK_TEXT)
    ? LIGHT_TEXT
    : DARK_TEXT;
}
