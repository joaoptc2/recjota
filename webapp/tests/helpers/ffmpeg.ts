import { spawnSync } from 'node:child_process';

/**
 * ffmpeg/ffprobe nos testes de vídeo. Numa máquina de desenvolvimento sem
 * eles, os testes de vídeo são pulados; **no CI não**: lá, sem ffmpeg, eles
 * rodam e falham com a instrução de instalar. Assim o pulo silencioso (o
 * CI verde sem testar nada de vídeo) não volta.
 */

let ffmpegAvailable: boolean | undefined;

/** ffmpeg e ffprobe no PATH (a imagem Docker tem; o CI instala no job `checks`). */
export function hasFfmpeg(): boolean {
  ffmpegAvailable ??=
    spawnSync('ffmpeg', ['-version']).status === 0 &&
    spawnSync('ffprobe', ['-version']).status === 0;
  return ffmpegAvailable;
}

/** A variável `CI` está ligada (o GitHub Actions define `CI=true`). */
export function isCi(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const value = env.CI?.trim().toLowerCase();
  return value !== undefined && value !== '' && value !== '0' && value !== 'false';
}

export type VideoTestsMode = 'run' | 'skip' | 'fail';

/** Com ffmpeg: roda. Sem ele: pula fora do CI e falha no CI. */
export function videoTestsMode(ci: boolean, available: boolean): VideoTestsMode {
  if (available) {
    return 'run';
  }
  return ci ? 'fail' : 'skip';
}

/** Para `describe.skipIf(...)`/`it.skipIf(...)` dos testes de vídeo. */
export function skipVideoTests(): boolean {
  return videoTestsMode(isCi(), hasFfmpeg()) === 'skip';
}

export const FFMPEG_MISSING_MESSAGE =
  'ffmpeg/ffprobe não encontrados no PATH, e os testes de vídeo não podem ser pulados no CI. Instale antes do npm test: sudo apt-get update && sudo apt-get install -y --no-install-recommends ffmpeg';

/** No `beforeAll` (ou no início) de todo teste de vídeo: sem ffmpeg, falha dizendo o que fazer. */
export function requireFfmpeg(): void {
  if (!hasFfmpeg()) {
    throw new Error(FFMPEG_MISSING_MESSAGE);
  }
}
