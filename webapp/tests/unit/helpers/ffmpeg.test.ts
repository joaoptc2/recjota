import { describe, expect, it } from 'vitest';
import { FFMPEG_MISSING_MESSAGE, isCi, videoTestsMode } from '../../helpers/ffmpeg';

describe('testes de vídeo sem ffmpeg: pulam fora do CI, falham no CI', () => {
  it('CI ligado pela variável (GitHub Actions: CI=true)', () => {
    expect(isCi({ CI: 'true' })).toBe(true);
    expect(isCi({ CI: '1' })).toBe(true);
    expect(isCi({})).toBe(false);
    expect(isCi({ CI: '' })).toBe(false);
    expect(isCi({ CI: 'false' })).toBe(false);
    expect(isCi({ CI: '0' })).toBe(false);
  });

  it('com ffmpeg roda; sem ele pula na máquina de desenvolvimento e falha no CI', () => {
    expect(videoTestsMode(false, true)).toBe('run');
    expect(videoTestsMode(true, true)).toBe('run');
    expect(videoTestsMode(false, false)).toBe('skip');
    expect(videoTestsMode(true, false)).toBe('fail');
    expect(FFMPEG_MISSING_MESSAGE).toContain('apt-get install -y --no-install-recommends ffmpeg');
  });
});
