import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll } from 'vitest';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { resetEnvCache } from '@/server/lib/env';
import { fakeRequest } from './next';

/**
 * Apoio dos testes de mídia: pasta de armazenamento própria do arquivo de
 * teste, arquivos de imagem e vídeo gerados na hora (sharp e ffmpeg) e o
 * login pelo cookie de sessão (para os route handlers).
 */

/** STORAGE_PATH numa pasta temporária só deste arquivo de teste. */
export function setupTemporaryStorage(prefix = 'rj-media-'): { root: () => string } {
  let root = '';
  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), prefix));
    process.env.STORAGE_PATH = root;
    resetEnvCache();
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.STORAGE_PATH;
    resetEnvCache();
  });
  return { root: () => root };
}

type Color = { r: number; g: number; b: number };

function solid(width: number, height: number, background: Color) {
  return sharp({ create: { width, height, channels: 3, background }, limitInputPixels: false });
}

/** Cor diferente a cada chamada (conteúdo diferente = checksum diferente). */
let colorSeed = 10;
export function nextColor(): Color {
  colorSeed = (colorSeed + 37) % 250;
  return { r: colorSeed, g: (colorSeed * 3) % 250, b: (colorSeed * 7) % 250 };
}

export function jpeg(width = 1080, height = 1350, color: Color = nextColor()): Promise<Buffer> {
  return solid(width, height, color).jpeg({ quality: 80 }).toBuffer();
}

export function png(width = 800, height = 600, color: Color = nextColor()): Promise<Buffer> {
  return solid(width, height, color).png().toBuffer();
}

export function gif(width = 64, height = 48, color: Color = nextColor()): Promise<Buffer> {
  return solid(width, height, color).gif().toBuffer();
}

export function webp(width = 640, height = 640, color: Color = nextColor()): Promise<Buffer> {
  return solid(width, height, color).webp().toBuffer();
}

/** JPEG com a tag EXIF Orientation (6 = girar 90°: a foto aparece em pé). */
export function jpegWithOrientation(
  width: number,
  height: number,
  orientation: number,
): Promise<Buffer> {
  return solid(width, height, nextColor()).jpeg().withMetadata({ orientation }).toBuffer();
}

let ffmpegAvailable: boolean | undefined;

/** ffmpeg e ffprobe no PATH (a imagem Docker tem; o CI precisa instalar). */
export function hasFfmpeg(): boolean {
  ffmpegAvailable ??=
    spawnSync('ffmpeg', ['-version']).status === 0 &&
    spawnSync('ffprobe', ['-version']).status === 0;
  return ffmpegAvailable;
}

/** Vídeo curto de teste (MP4 H.264, ou MOV), gerado com o ffmpeg. */
export function makeVideo(
  directory: string,
  options: {
    seconds?: number;
    width?: number;
    height?: number;
    format?: 'mp4' | 'mov';
    rotation?: number;
    name?: string;
  } = {},
): string {
  const { seconds = 1.5, width = 320, height = 240, format = 'mp4', rotation } = options;
  const base = path.join(directory, options.name ?? `video-${Date.now()}-${colorSeed++}`);
  const plain = `${base}-src.${format}`;
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc=duration=${seconds}:size=${width}x${height}:rate=10`,
    '-pix_fmt',
    'yuv420p',
    plain,
  ]);
  if (rotation === undefined) {
    return plain;
  }
  const rotated = `${base}.${format}`;
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-display_rotation',
    String(rotation),
    '-i',
    plain,
    '-c',
    'copy',
    rotated,
  ]);
  return rotated;
}

/** Entra como o usuário (cookie de sessão da requisição falsa). */
export async function signIn(userId: number): Promise<void> {
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

/** Corpo em partes (sem Content-Length) que conta quanto foi lido. */
export function chunkedBody(totalBytes: number, chunkBytes = 256 * 1024) {
  const counter = { read: 0 };
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunkBytes, totalBytes - sent);
      sent += size;
      counter.read = sent;
      controller.enqueue(new Uint8Array(size));
    },
  });
  return { stream, counter };
}
