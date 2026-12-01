// Gera os ícones do PWA em public/icons a partir de um SVG desenhado aqui
// (quadrado na cor da marca com o visto de "aprovado"). Rodar só quando o
// desenho mudar:  node scripts/generate-icons.mjs
// Os PNGs gerados ficam versionados (o build não depende deste script).
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const OUT = fileURLToPath(new URL('../public/icons/', import.meta.url));
const BRAND = '#4f46e5';

/** `padding` = fração do lado reservada como margem (ícone "maskable"). */
function svg({ rounded = true, padding = 0.18, background = true } = {}) {
  const size = 512;
  const inner = size * (1 - padding * 2);
  const offset = size * padding;
  const scale = inner / 24;
  const radius = rounded ? 112 : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="Recjota">
  <title>Recjota</title>
  ${background ? `<rect width="${size}" height="${size}" rx="${radius}" fill="${BRAND}"/>` : ''}
  <g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9 11l3 3L22 4"/>
    <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
  </g>
</svg>
`;
}

await mkdir(OUT, { recursive: true });
const regular = svg();
const maskable = svg({ rounded: false, padding: 0.26 });
await writeFile(`${OUT}icon.svg`, regular);

const targets = [
  { file: 'icon-192.png', source: regular, size: 192 },
  { file: 'icon-512.png', source: regular, size: 512 },
  { file: 'icon-maskable-512.png', source: maskable, size: 512 },
  { file: 'apple-touch-icon.png', source: svg({ rounded: false, padding: 0.2 }), size: 180 },
  // Selo da notificação no Android: só o desenho (o sistema usa o alfa).
  { file: 'badge-72.png', source: svg({ padding: 0.08, background: false }), size: 72 },
];
for (const target of targets) {
  await sharp(Buffer.from(target.source))
    .resize(target.size, target.size)
    .png()
    .toFile(`${OUT}${target.file}`);
}
console.log(`Ícones gravados em ${OUT}`);
