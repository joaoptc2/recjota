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
 * Cor primária padrão da agência quando nada foi configurado (`AGENCY_PRIMARY_COLOR` vazio e
 * nada salvo em Configurações): a tinta da identidade RecJota (ARQUITETURA §33 e §34). Até a
 * Fase 1 era o índigo `#4F46E5` do Laravel. O texto sobre ela sai branco (`readableTextColor`,
 * 19,8:1).
 */
export const DEFAULT_PRIMARY_COLOR = '#0A0A0A';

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

// ---------------------------------------------------------------------------
// Linha dos gráficos (WCAG 1.4.11)

/**
 * Fundo dos cartões (`.card` do globals.css): `bg-white` no tema claro e `bg-slate-900` no
 * escuro (o `oklch(20.8% 0.042 265.755)` do Tailwind 4 é um pouco mais escuro que `#0F172A`, o
 * que só aumenta o contraste de uma linha clara).
 */
export const CARD_BACKGROUND = Object.freeze({ light: '#FFFFFF', dark: '#0F172A' });

/** Contraste mínimo de objeto gráfico contra o fundo (WCAG 1.4.11). */
export const GRAPHIC_CONTRAST = 3;

function toHex(rgb: readonly number[]): string {
  return `#${rgb
    .map((value) =>
      Math.round(Math.min(255, Math.max(0, value)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
    .toUpperCase()}`;
}

/**
 * Cor de um traço (linha de gráfico) com pelo menos `minimum`:1 contra `background`: a própria
 * cor quando já passa; senão a cor misturada com preto ou branco — o que tiver mais contraste
 * com o fundo — em passos de 5%, só até passar (mantém o tom da marca).
 */
export function graphicColorOn(
  color: string,
  background: string,
  minimum: number = GRAPHIC_CONTRAST,
): string {
  if (contrastRatio(color, background) >= minimum) {
    return color;
  }
  const rgb = parseHexColor(color) ?? [0, 0, 0];
  const target = readableTextColor(background) === LIGHT_TEXT ? 255 : 0;
  for (let step = 1; step <= 20; step += 1) {
    const amount = step / 20;
    const mixed = toHex(rgb.map((value) => value + (target - value) * amount));
    if (contrastRatio(mixed, background) >= minimum) {
      return mixed;
    }
  }
  return toHex([target, target, target]);
}

/**
 * As duas cores da linha de um gráfico sobre o cartão: no tema claro e no escuro, cada uma com
 * 3:1 contra o fundo daquele tema. A cor do cliente vale qualquer hex (`brand_colors.primary`):
 * um primário quase branco sumia no tema claro, e o índigo padrão da agência ficava em 2,8:1 no
 * escuro.
 */
export function chartLineColors(color: string): { light: string; dark: string } {
  return {
    light: graphicColorOn(color, CARD_BACKGROUND.light),
    dark: graphicColorOn(color, CARD_BACKGROUND.dark),
  };
}
