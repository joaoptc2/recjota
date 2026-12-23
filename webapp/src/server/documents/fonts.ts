import 'server-only';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

/**
 * As fontes da marca embutidas no documento (ESPEC-FASES-2-4, A.7; passo C3): Inter (texto),
 * Inter Tight (títulos) e JetBrains Mono (rótulos e códigos), cada uma como `@font-face` com o
 * `.woff2` latin variável em `data:` — o renderizador do PDF roda sem rede (toda requisição é
 * barrada), então nenhuma fonte pode vir de URL. Os arquivos vêm dos pacotes
 * `@fontsource-variable/*` (em `dependencies`, também no `node_modules` do worker na imagem), achados
 * por `createRequire(import.meta.url).resolve(...)`: o `scripts/build-worker.mjs` não muda.
 *
 * O subconjunto latin cobre o português (acentos, "ç", "º", "§", "•", "→" e as aspas tipográficas);
 * o que faltar cai na fonte do sistema da pilha de cada família.
 */

export interface BrandFontFile {
  family: 'Inter' | 'Inter Tight' | 'JetBrains Mono';
  /** Faixa de pesos do arquivo variável. */
  weight: string;
  /** Especificador do pacote (resolvido pelo `require.resolve` do Node). */
  specifier: string;
}

export const BRAND_FONT_FILES: readonly BrandFontFile[] = Object.freeze([
  {
    family: 'Inter',
    weight: '100 900',
    specifier: '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  },
  {
    family: 'Inter Tight',
    weight: '100 900',
    specifier: '@fontsource-variable/inter-tight/files/inter-tight-latin-wght-normal.woff2',
  },
  {
    family: 'JetBrains Mono',
    weight: '100 800',
    specifier: '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2',
  },
]);

/** As pilhas de fonte do documento (a família da marca primeiro, depois as do sistema). */
export const BRAND_FONT_STACKS = Object.freeze({
  text: "'Inter', 'Noto Sans', 'DejaVu Sans', Arial, sans-serif",
  title: "'Inter Tight', 'Inter', 'Noto Sans', 'DejaVu Sans', Arial, sans-serif",
  mono: "'JetBrains Mono', 'Noto Sans Mono', 'DejaVu Sans Mono', monospace",
});

let cachedCss: string | null = null;

/** O `@font-face` de uma fonte com o arquivo em `data:` (base64). */
export function fontFaceCss(family: string, weight: string, woff2: Buffer): string {
  return (
    `@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};` +
    `font-display:block;src:url(data:font/woff2;base64,${woff2.toString('base64')}) format('woff2');}`
  );
}

/**
 * As três `@font-face` da marca, lidas do disco uma vez por processo. Arquivo ausente (pacote fora
 * da imagem) lança: o PDF sem a fonte da marca sairia diferente do aprovado, então falha alto.
 */
export function brandFontFacesCss(): string {
  if (cachedCss !== null) {
    return cachedCss;
  }
  const require = createRequire(import.meta.url);
  cachedCss = BRAND_FONT_FILES.map((font) =>
    fontFaceCss(font.family, font.weight, readFileSync(require.resolve(font.specifier))),
  ).join('\n');
  return cachedCss;
}
