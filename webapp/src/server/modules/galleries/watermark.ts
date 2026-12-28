import 'server-only';
import sharp, { type OverlayOptions } from 'sharp';
import { MEDIA_MAX_INPUT_PIXELS } from '@/server/modules/media/media-tools';
import {
  GALLERY_LIMITS,
  type WatermarkConfig,
  type WatermarkSize,
  watermarkTileOffset,
} from '@/shared/rules/galleries';

/**
 * Marca d'água das provas das galerias (ESPEC-FASES-2-4, F.7.1), com o sharp:
 *
 * - base: a foto orientada pelo EXIF e reduzida a no máximo 1600 px no lado maior (nunca amplia),
 *   **sem** metadados (EXIF e GPS ficam de fora: o sharp não copia nada sem `withMetadata`);
 * - bloco da marca: texto (SVG gerado aqui, com escape de XML, fonte Noto Sans/Liberation Sans da
 *   imagem Docker e reserva `sans-serif`) ou o logo da agência (WebP com alfa, opacidade por
 *   `linear`);
 * - mosaico: o bloco repetido em linhas desencontradas por toda a foto e girado a −30°, com o
 *   começo deslocado por foto (`watermarkTileOffset`): a mesma marca não cai no mesmo lugar em
 *   duas fotos, o que dificulta tirá-la comparando várias;
 * - prova em WebP q75; grade de 480 px em WebP q70, com a marca só se "Marcar também as
 *   miniaturas da grade" estiver ligado.
 *
 * O tamanho do texto e do logo é uma fração do lado menor da imagem marcada: a prévia de 800 px e
 * a prova de 1600 px ficam com a mesma cara. Nada aqui grava em disco nem fala com o banco.
 */

/** Ângulo do mosaico (decisão G-D3). */
export const WATERMARK_ANGLE = -30;

/** Fontes do texto, na ordem: as duas vêm na imagem Docker; fora dela, a do sistema. */
export const WATERMARK_FONT_FAMILY = 'Noto Sans, Liberation Sans, DejaVu Sans, sans-serif';

/** Altura do texto, em fração do lado menor da imagem marcada (Pequeno, Médio, Grande). */
export const WATERMARK_TEXT_SCALE: Readonly<Record<WatermarkSize, number>> = Object.freeze({
  sm: 0.035,
  md: 0.05,
  lg: 0.07,
});

/** Largura do logo, em fração do lado menor da imagem marcada. */
export const WATERMARK_LOGO_SCALE: Readonly<Record<WatermarkSize, number>> = Object.freeze({
  sm: 0.14,
  md: 0.2,
  lg: 0.28,
});

/** Lado maior da prévia ao vivo (F.6.1: WebP de 800 px, sem gravar). */
export const WATERMARK_PREVIEW_SIDE = 800;

const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 } as const;

/** Escape dos cinco caracteres especiais do XML (o texto da marca vem do formulário). */
export function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/**
 * SVG de uma linha de texto da marca: branco com a opacidade escolhida e um contorno escuro mais
 * fraco (a marca aparece em foto clara e em foto escura). A caixa é larga o bastante para letras
 * maiúsculas em negrito; o texto vai centralizado.
 */
export function watermarkTextSvg(
  text: string,
  fontSize: number,
  opacity: number,
): { svg: string; width: number; height: number } {
  const size = Math.max(8, Math.round(fontSize));
  const characters = Math.max(1, Array.from(text).length);
  const width = Math.ceil(characters * size * 0.72) + size * 2;
  const height = Math.ceil(size * 1.8);
  const stroke = Math.max(1, Math.round(size / 24));
  const fill = Math.min(1, Math.max(0, opacity)).toFixed(2);
  const outline = Math.min(1, Math.max(0, opacity * 0.6)).toFixed(2);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<text x="50%" y="50%" dominant-baseline="central" text-anchor="middle" ` +
    `font-family="${escapeXml(WATERMARK_FONT_FAMILY)}" font-weight="700" font-size="${size}" ` +
    `fill="#FFFFFF" fill-opacity="${fill}" stroke="#000000" stroke-opacity="${outline}" ` +
    `stroke-width="${stroke}" paint-order="stroke">${escapeXml(text)}</text></svg>`;
  return { svg, width, height };
}

/** Um bloco da marca (texto ou logo) sem girar, com o espaçamento entre os blocos do mosaico. */
export interface WatermarkBlock {
  data: Buffer;
  width: number;
  height: number;
  /** Espaço entre dois blocos da mesma linha. */
  gapX: number;
  /** Espaço entre duas linhas. */
  gapY: number;
}

/**
 * O bloco da marca para a imagem marcada com lado menor `shortSide`: o texto (recortado rente às
 * letras) ou o logo com a opacidade escolhida, ainda sem girar. O logo é o WebP de
 * `agencia/marca-dagua/<sha256>.webp` (quem chama lê o arquivo); sem ele, a marca de logo não pode
 * ser montada.
 */
export async function buildWatermarkBlock(
  config: WatermarkConfig,
  shortSide: number,
  logo: Buffer | null,
): Promise<WatermarkBlock> {
  if (config.kind === 'text') {
    const fontSize = Math.max(8, Math.round(shortSide * WATERMARK_TEXT_SCALE[config.size]));
    const { svg } = watermarkTextSvg(config.text, fontSize, config.opacity);
    const rendered = await sharp(Buffer.from(svg)).png().toBuffer();
    let trimmed: { data: Buffer; info: { width: number; height: number } };
    try {
      trimmed = await sharp(rendered).trim().png().toBuffer({ resolveWithObject: true });
    } catch {
      // Nada para recortar (texto que não desenhou nada): usa a caixa inteira.
      trimmed = await sharp(rendered).png().toBuffer({ resolveWithObject: true });
    }
    return {
      data: trimmed.data,
      width: trimmed.info.width,
      height: trimmed.info.height,
      gapX: Math.round(fontSize * 1.6),
      gapY: Math.round(fontSize * 2.2),
    };
  }
  if (logo === null) {
    throw new WatermarkLogoMissingError();
  }
  const width = Math.max(16, Math.round(shortSide * WATERMARK_LOGO_SCALE[config.size]));
  // Em dois passos: o `linear` com 4 bandas exige o alfa já presente na entrada.
  const resized = await sharp(logo, { limitInputPixels: MEDIA_MAX_INPUT_PIXELS })
    .ensureAlpha()
    .resize({ width })
    .png()
    .toBuffer();
  const { data, info } = await sharp(resized)
    .linear([1, 1, 1, config.opacity], [0, 0, 0, 0])
    .png()
    .toBuffer({ resolveWithObject: true });
  return {
    data,
    width: info.width,
    height: info.height,
    gapX: Math.round(info.width * 0.6),
    gapY: Math.round(info.height * 1.4),
  };
}

/** O logo da marca d'água não está no armazenamento (enviado e apagado, ou nunca enviado). */
export class WatermarkLogoMissingError extends Error {
  constructor() {
    super("O logo da marca d'água não foi encontrado no armazenamento.");
    this.name = 'WatermarkLogoMissingError';
  }
}

/**
 * Camada da marca do tamanho exato da imagem: os blocos em linhas desencontradas (cada linha
 * deslocada meio passo) numa tela quadrada maior que a diagonal da foto, a tela inteira girada a
 * −30° e o centro recortado. O começo do mosaico é deslocado por foto (`watermarkTileOffset`).
 * Girar o mosaico inteiro, e não cada bloco, mantém as linhas igualmente espaçadas (o bloco girado
 * sozinho deixava vãos grandes entre as marcas).
 */
export async function watermarkOverlay(
  width: number,
  height: number,
  block: WatermarkBlock,
  itemUlid: string,
): Promise<Buffer> {
  const pitchX = block.width + block.gapX;
  const pitchY = block.height + block.gapY;
  const side = Math.ceil(Math.hypot(width, height)) + 2 * Math.max(pitchX, pitchY);
  const offset = watermarkTileOffset(itemUlid, Math.max(pitchX, pitchY));
  const startX = offset.x % pitchX;
  const startY = offset.y % pitchY;
  const overlays: OverlayOptions[] = [];
  for (let row = 0, top = startY; top + block.height <= side; row++, top += pitchY) {
    const shift = row % 2 === 1 ? Math.round(pitchX / 2) : 0;
    for (let left = (startX + shift) % pitchX; left + block.width <= side; left += pitchX) {
      overlays.push({ input: block.data, left, top });
    }
  }
  const mosaic = await sharp({
    create: { width: side, height: side, channels: 4, background: TRANSPARENT },
  })
    .composite(overlays)
    .png()
    .toBuffer();
  const { data, info } = await sharp(mosaic)
    .rotate(WATERMARK_ANGLE, { background: TRANSPARENT })
    .png()
    .toBuffer({ resolveWithObject: true });
  return sharp(data)
    .extract({
      left: Math.floor((info.width - width) / 2),
      top: Math.floor((info.height - height) / 2),
      width,
      height,
    })
    .png()
    .toBuffer();
}

interface RawImage {
  data: Buffer;
  width: number;
  height: number;
  channels: 1 | 2 | 3 | 4;
}

/** Decodifica a foto orientada e reduzida a `maxSide` (nunca amplia), em pixels crus. */
async function decodeBase(input: string | Buffer, maxSide: number): Promise<RawImage> {
  const { data, info } = await sharp(input, {
    limitInputPixels: MEDIA_MAX_INPUT_PIXELS,
    sequentialRead: true,
    animated: false,
  })
    .rotate()
    .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

function fromRaw(image: RawImage) {
  return sharp(image.data, {
    raw: { width: image.width, height: image.height, channels: image.channels },
  });
}

/** A imagem com a marca aplicada, em pixels crus (mesmo tamanho e canais da base). */
async function applyWatermark(
  image: RawImage,
  config: WatermarkConfig,
  logo: Buffer | null,
  itemUlid: string,
): Promise<RawImage> {
  const block = await buildWatermarkBlock(config, Math.min(image.width, image.height), logo);
  const overlay = await watermarkOverlay(image.width, image.height, block, itemUlid);
  const { data, info } = await fromRaw(image)
    .composite([{ input: overlay }])
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

export interface RenderedProof {
  proof: Buffer;
  grid: Buffer;
  width: number;
  height: number;
}

/**
 * Prova (até 1600 px, com marca, WebP q75) e grade (480 px de largura, WebP q70, com marca só se
 * `watermarkOnGrid`) de uma foto. Erro do sharp ao ler a foto (arquivo corrompido, formato que não
 * decodifica, pixels demais) sai como está: quem chama marca a prova como falha.
 */
export async function renderGalleryProof(input: {
  source: string | Buffer;
  itemUlid: string;
  config: WatermarkConfig;
  logo: Buffer | null;
  watermarkOnGrid: boolean;
}): Promise<RenderedProof> {
  const base = await decodeBase(input.source, GALLERY_LIMITS.proofMaxSide);
  const marked = await applyWatermark(base, input.config, input.logo, input.itemUlid);
  const proof = await fromRaw(marked).webp({ quality: 75 }).toBuffer();
  const grid = await fromRaw(input.watermarkOnGrid ? marked : base)
    .resize({ width: GALLERY_LIMITS.gridWidth, withoutEnlargement: true })
    .webp({ quality: 70 })
    .toBuffer();
  return { proof, grid, width: marked.width, height: marked.height };
}

/** Prévia ao vivo da marca numa foto (800 px, WebP q75), sem gravar nada. */
export async function renderWatermarkPreview(input: {
  source: string | Buffer;
  itemUlid: string;
  config: WatermarkConfig;
  logo: Buffer | null;
}): Promise<Buffer> {
  const base = await decodeBase(input.source, WATERMARK_PREVIEW_SIDE);
  const marked = await applyWatermark(base, input.config, input.logo, input.itemUlid);
  return fromRaw(marked).webp({ quality: 75 }).toBuffer();
}
