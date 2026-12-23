// Gera os ícones do PWA em public/icons a partir do símbolo da RecJota (o ponto de gravação
// vermelho dentro dos colchetes de timecode, o mesmo de src/components/brand/brand-mark.tsx;
// identidade visual, ARQUITETURA §33): fundo INK, colchetes PAPER, ponto REC RED. Rodar só
// quando o desenho mudar:  node scripts/generate-icons.mjs
// Os PNGs gerados ficam versionados (o build não depende deste script).
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const OUT = fileURLToPath(new URL('../public/icons/', import.meta.url));
const INK = '#0A0A0A';
const PAPER = '#F4EFE6';
const REC_RED = '#E63946';

/**
 * O símbolo desenhado em 48 unidades (como o BrandMark), com `size` px de lado a partir de
 * `offset` px, num quadro de 512.
 */
function symbol({ size, offset, bracket, dot }) {
  const scale = size / 48;
  return `<g transform="translate(${offset} ${offset}) scale(${scale})"><g fill="none" stroke="${bracket}" stroke-width="3.6" stroke-linecap="square"><path d="M5 15V5h10"/><path d="M33 5h10v10"/><path d="M43 33v10H33"/><path d="M15 43H5V33"/></g><circle cx="24" cy="24" r="8.5" fill="${dot}"/></g>`;
}

/** Ícone comum: quadrado arredondado em tinta, símbolo ocupando 62,5% do lado. */
const regular = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="RecJota">
  <title>RecJota</title>
  <rect width="512" height="512" rx="112" fill="${INK}"/>
  ${symbol({ size: 320, offset: 96, bracket: PAPER, dot: REC_RED })}
</svg>
`;

/** "Maskable" e Apple: sem cantos (o sistema recorta) e com margem maior (zona segura de 80%). */
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${INK}"/>${symbol({ size: 256, offset: 128, bracket: PAPER, dot: REC_RED })}</svg>`;

/** Selo da notificação no Android: só o desenho, em branco (o sistema usa o alfa). */
const badge = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${symbol({ size: 400, offset: 56, bracket: '#FFFFFF', dot: '#FFFFFF' })}</svg>`;

await mkdir(OUT, { recursive: true });
await writeFile(`${OUT}icon.svg`, regular);

const targets = [
  { file: 'icon-192.png', source: regular, size: 192 },
  { file: 'icon-512.png', source: regular, size: 512 },
  { file: 'icon-maskable-512.png', source: maskable, size: 512 },
  { file: 'apple-touch-icon.png', source: maskable, size: 180 },
  { file: 'badge-72.png', source: badge, size: 72 },
];
for (const target of targets) {
  await sharp(Buffer.from(target.source))
    .resize(target.size, target.size)
    .png()
    .toFile(`${OUT}${target.file}`);
}
console.log(`Ícones gravados em ${OUT}`);
