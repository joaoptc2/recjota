import 'server-only';
import { execFile } from 'node:child_process';
import { fileTypeFromFile } from 'file-type';
import sharp, { type Metadata } from 'sharp';
import { logger } from '@/server/lib/logger';

/**
 * Leitura técnica dos arquivos de mídia: MIME real pela assinatura
 * (file-type, MIDIA-019), dimensões da imagem (sharp, só o cabeçalho) e do
 * vídeo (ffprobe), e o quadro de capa do vídeo (ffmpeg). No Laravel não
 * havia ffmpeg: vídeo ficava sem dimensões, sem duração e sem miniatura
 * (Adaptações para a VPS, item 5).
 *
 * ffmpeg e ffprobe vêm do PATH (instalados na imagem Docker); cada chamada
 * tem tempo limite e é encerrada à força quando passa dele.
 */

export const FFPROBE_BIN = 'ffprobe';
export const FFMPEG_BIN = 'ffmpeg';
export const FFPROBE_TIMEOUT_MS = 15_000;
export const FFMPEG_TIMEOUT_MS = 30_000;

/**
 * Teto de pixels da imagem de entrada: acima disso o envio é recusado com
 * mensagem (MIDIA-402) e o sharp não decodifica (`limitInputPixels`). 120
 * megapixels cobrem as câmeras de celular de 108 MP.
 */
export const MEDIA_MAX_INPUT_PIXELS = 120_000_000;

/** MIME real pela assinatura; `null` quando não reconhece (texto, por exemplo; MIDIA-406). */
export async function detectMime(absolutePath: string): Promise<string | null> {
  const detected = await fileTypeFromFile(absolutePath);
  return detected?.mime ?? null;
}

export interface MediaDimensions {
  width: number | null;
  height: number | null;
  durationMs: number | null;
}

export class MediaReadError extends Error {
  constructor(
    message: string,
    readonly reason: 'unreadable' | 'too_many_pixels' | 'tool_missing',
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'MediaReadError';
  }
}

/**
 * Dimensões da imagem já orientadas pelo EXIF (decisão de MIDIA-346: no
 * Laravel o `getimagesize` ignorava a orientação e a foto de celular em
 * retrato ficava com largura e altura trocadas, embora a miniatura saísse em
 * pé; aqui as dimensões gravadas são as da imagem como ela aparece, as
 * mesmas da miniatura e da publicação). Lê só o cabeçalho.
 */
export async function readImageDimensions(absolutePath: string): Promise<MediaDimensions> {
  let metadata: Metadata;
  try {
    metadata = await sharp(absolutePath, { limitInputPixels: false }).metadata();
  } catch (error) {
    throw new MediaReadError('Imagem ilegível', 'unreadable', { cause: error });
  }
  const width = metadata.width;
  const height = metadata.height;
  if (!width || !height) {
    throw new MediaReadError('Imagem sem dimensões', 'unreadable');
  }
  // GIF animado: aberto sem `animated`, largura e altura são as de um quadro.
  if (width * height > MEDIA_MAX_INPUT_PIXELS) {
    throw new MediaReadError('Imagem grande demais', 'too_many_pixels');
  }
  return { width: metadata.autoOrient.width, height: metadata.autoOrient.height, durationMs: null };
}

function run(
  bin: string,
  args: readonly string[],
  options: { timeoutMs: number; maxBuffer: number; binary?: boolean },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      [...args],
      {
        timeout: options.timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: options.maxBuffer,
        encoding: 'buffer',
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'ENOENT') {
            reject(
              new MediaReadError(`${bin} não encontrado no PATH`, 'tool_missing', { cause: error }),
            );
            return;
          }
          const detail = Buffer.isBuffer(stderr) ? stderr.toString('utf8').slice(0, 500) : '';
          reject(new MediaReadError(`${bin} falhou: ${detail}`, 'unreadable', { cause: error }));
          return;
        }
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout)));
      },
    );
  });
}

/**
 * Opções de entrada do ffprobe/ffmpeg sobre arquivo enviado pelo usuário
 * (defesa em profundidade): só os protocolos `file` e `pipe`, e o demuxer
 * `mov` forçado (o que lê MP4 e MOV, os únicos vídeos aceitos pela
 * assinatura). Sem isso o ffmpeg adivinha o formato pelo conteúdo e
 * demuxers como `concat` ou `hls` seguem referências a outros arquivos ou
 * URLs: um texto "ffconcat version 1.0 / file 'outro.mp4'" seria lido como o
 * vídeo que ele aponta.
 */
export const VIDEO_INPUT_HARDENING = Object.freeze([
  '-protocol_whitelist',
  'file,pipe',
  '-f',
  'mov',
] as const);

interface ProbeStream {
  codec_type?: string;
  width?: number;
  height?: number;
  duration?: string;
  tags?: { rotate?: string };
  side_data_list?: Array<{ rotation?: number | string }>;
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { duration?: string };
}

/** Rotação do vídeo (metadado do celular): 90/270 trocam largura e altura. */
function streamRotation(stream: ProbeStream): number {
  const fromSideData = stream.side_data_list?.find((item) => item.rotation !== undefined)?.rotation;
  const raw = fromSideData ?? stream.tags?.rotate;
  const value = Number(raw ?? 0);
  return Number.isFinite(value) ? ((Math.round(value) % 360) + 360) % 360 : 0;
}

/**
 * Dimensões (como o vídeo aparece, considerando a rotação gravada pelo
 * celular) e duração do vídeo, pelo ffprobe. Sem fluxo de vídeo → ilegível.
 */
export async function probeVideo(absolutePath: string): Promise<MediaDimensions> {
  const output = await run(
    FFPROBE_BIN,
    [
      '-v',
      'error',
      ...VIDEO_INPUT_HARDENING,
      '-print_format',
      'json',
      '-show_entries',
      'stream=codec_type,width,height,duration:stream_tags=rotate:stream_side_data=rotation:format=duration',
      absolutePath,
    ],
    { timeoutMs: FFPROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
  );
  let parsed: ProbeOutput;
  try {
    parsed = JSON.parse(output.toString('utf8')) as ProbeOutput;
  } catch (error) {
    throw new MediaReadError('Saída do ffprobe ilegível', 'unreadable', { cause: error });
  }
  const video = parsed.streams?.find((stream) => stream.codec_type === 'video');
  if (video === undefined || !video.width || !video.height) {
    throw new MediaReadError('Arquivo sem fluxo de vídeo', 'unreadable');
  }
  const rotated = streamRotation(video) % 180 !== 0;
  const seconds = Number(parsed.format?.duration ?? video.duration);
  return {
    width: rotated ? video.height : video.width,
    height: rotated ? video.width : video.height,
    durationMs: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null,
  };
}

/**
 * Quadro de capa do vídeo em PNG (até 1080 px de largura), tirado em 1 s
 * (ou na metade, em vídeo mais curto que 2 s). O ffmpeg já aplica a rotação
 * gravada pelo celular. Se o ponto escolhido não render quadro, tenta o
 * início.
 */
export async function extractVideoFrame(
  absolutePath: string,
  durationMs: number | null,
): Promise<Buffer> {
  const at = durationMs === null ? 0 : Math.min(1, durationMs / 2000);
  const attempt = (seconds: number) =>
    run(
      FFMPEG_BIN,
      [
        '-nostdin',
        '-v',
        'error',
        '-ss',
        seconds.toFixed(3),
        ...VIDEO_INPUT_HARDENING,
        '-i',
        absolutePath,
        '-frames:v',
        '1',
        '-vf',
        "scale='min(1080,iw)':-2",
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        'pipe:1',
      ],
      { timeoutMs: FFMPEG_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
    );
  let frame = await attempt(at);
  if (frame.length === 0 && at > 0) {
    logger.debug(
      { file: absolutePath },
      'Sem quadro no ponto escolhido; tentando o início do vídeo',
    );
    frame = await attempt(0);
  }
  if (frame.length === 0) {
    throw new MediaReadError('O ffmpeg não devolveu nenhum quadro', 'unreadable');
  }
  return frame;
}

/** Miniatura e preview WebP (MIDIA-026): largura máxima, nunca amplia, orientação aplicada. */
export async function renderDerivatives(
  input: string | Buffer,
  sizes: ReadonlyArray<{ width: number; quality: number }>,
): Promise<Buffer[]> {
  const base = sharp(input, {
    limitInputPixels: MEDIA_MAX_INPUT_PIXELS,
    sequentialRead: true,
    animated: false,
  }).rotate();
  return Promise.all(
    sizes.map((size) =>
      base
        .clone()
        .resize({ width: size.width, withoutEnlargement: true })
        .webp({ quality: size.quality })
        .toBuffer(),
    ),
  );
}
