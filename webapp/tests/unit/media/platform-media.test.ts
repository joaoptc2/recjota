import { describe, expect, it } from 'vitest';
import { AccountType, PostType } from '@/shared/enums';
import {
  firstValidationError,
  megabytesLabel,
  mergeValidation,
  type PlatformMediaInput,
  ratioLabel,
  secondsLabel,
  validateMediaForPlatform,
  validatePostMediaForPlatform,
  validationPasses,
} from '@/shared/rules/platform-media';

/**
 * Regras de mídia do Instagram (tests/Unit/Domain/PlatformMediaValidatorTest.php
 * e PlatformMediaValidator.php). Os atributos imitam o MediaAssetFactory do
 * Laravel: imagem JPEG 1080×1350 de 1,2 MB; vídeo MP4 1080×1920 de 20 MB.
 */
function image(attrs: Partial<PlatformMediaInput> = {}): PlatformMediaInput {
  return {
    filename: 'imagem.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: 1_200_000,
    width: 1080,
    height: 1350,
    durationMs: null,
    ...attrs,
  };
}

function video(seconds = 30, attrs: Partial<PlatformMediaInput> = {}): PlatformMediaInput {
  return {
    filename: 'video.mp4',
    mimeType: 'video/mp4',
    sizeBytes: 20_000_000,
    width: 1080,
    height: 1920,
    durationMs: seconds * 1000,
    ...attrs,
  };
}

describe('PlatformMediaValidatorTest (paridade)', () => {
  it('imagem 4:5 passa no feed (MIDIA-327)', () => {
    expect(validationPasses(validateMediaForPlatform(image(), PostType.FeedImage))).toBe(true);
  });

  it('imagem panorâmica demais é reprovada com a proporção em texto (MIDIA-328)', () => {
    const result = validateMediaForPlatform(
      image({ filename: 'banner.jpg', width: 1920, height: 600 }),
      PostType.FeedImage,
    );
    expect(validationPasses(result)).toBe(false);
    expect(firstValidationError(result)).toBe(
      'banner.jpg: proporção 3,20:1 fora do aceito pelo feed (entre 4:5 e 1.91:1). Recorte antes de agendar.',
    );
  });

  it('imagem acima de 8 MB é reprovada (MIDIA-329, MIDIA-131)', () => {
    const result = validateMediaForPlatform(
      image({ sizeBytes: 12 * 1024 * 1024 }),
      PostType.FeedImage,
    );
    expect(firstValidationError(result)).toBe('imagem.jpg: 12,0 MB — o limite para imagem é 8 MB.');
  });

  it('imagem estreita demais é reprovada (MIDIA-330, MIDIA-132)', () => {
    const result = validateMediaForPlatform(image({ width: 200, height: 250 }), PostType.FeedImage);
    expect(firstValidationError(result)).toBe('imagem.jpg: 200px de largura — o mínimo é 320px.');
  });

  it('GIF não é aceito pelo Instagram (MIDIA-331, MIDIA-130)', () => {
    const result = validateMediaForPlatform(
      image({ mimeType: 'image/gif', filename: 'meme.gif' }),
      PostType.FeedImage,
    );
    expect(firstValidationError(result)).toBe(
      'meme.gif: o Instagram aceita apenas JPEG e PNG em imagens.',
    );
  });

  it('Reel acima de 90 s é reprovado (MIDIA-332, MIDIA-137)', () => {
    const result = validateMediaForPlatform(video(120), PostType.Reel);
    expect(validationPasses(result)).toBe(false);
    expect(firstValidationError(result)).toBe(
      'video.mp4: 120s de duração — o limite para Reel é 90s.',
    );
  });

  it('Story acima de 60 s é reprovado (MIDIA-333)', () => {
    expect(firstValidationError(validateMediaForPlatform(video(75), PostType.Story))).toContain(
      'limite para Story é 60s',
    );
  });

  it('vídeo de feed curto demais é reprovado (MIDIA-334, MIDIA-138)', () => {
    const result = validateMediaForPlatform(
      video(2, { width: 1080, height: 1080 }),
      PostType.FeedVideo,
    );
    expect(firstValidationError(result)).toBe(
      'video.mp4: 2s — vídeo de feed precisa de ao menos 3s.',
    );
  });

  it('Reel fora de 9:16 gera aviso e não erro (MIDIA-335, MIDIA-139)', () => {
    const result = validateMediaForPlatform(
      video(30, { width: 1080, height: 1080 }),
      PostType.Reel,
    );
    expect(validationPasses(result)).toBe(true);
    expect(result.warnings).toEqual([
      'video.mp4: Reel ficam melhores em 9:16; esta mídia está em 1:1.',
    ]);
  });
});

describe('regras da plataforma (casos de MIDIA-039 a MIDIA-054)', () => {
  it('resultado: erros bloqueiam, avisos só informam; merge concatena; primeiro erro (MIDIA-017)', () => {
    const merged = mergeValidation(
      { errors: ['a'], warnings: ['w1'] },
      { errors: [], warnings: ['w2'] },
      { errors: ['b'], warnings: [] },
    );
    expect(merged).toEqual({ errors: ['a', 'b'], warnings: ['w1', 'w2'] });
    expect(validationPasses(merged)).toBe(false);
    expect(firstValidationError(merged)).toBe('a');
    const onlyWarnings = { errors: [], warnings: ['w'] };
    expect(validationPasses(onlyWarnings)).toBe(true);
    expect(firstValidationError(onlyWarnings)).toBeNull();
  });

  it('WebP é aceito na biblioteca mas reprovado aqui (MIDIA-041, MIDIA-247); PNG passa', () => {
    expect(
      validationPasses(
        validateMediaForPlatform(image({ mimeType: 'image/webp' }), PostType.FeedImage),
      ),
    ).toBe(false);
    expect(
      validationPasses(
        validateMediaForPlatform(image({ mimeType: 'image/png' }), PostType.FeedImage),
      ),
    ).toBe(true);
  });

  it('MIME nulo segue as regras de imagem; campo ausente pula a regra (MIDIA-040, MIDIA-051)', () => {
    const bare = {
      filename: 'x',
      mimeType: null,
      sizeBytes: null,
      width: null,
      height: null,
      durationMs: null,
    };
    expect(validateMediaForPlatform(bare, PostType.FeedImage)).toEqual({
      errors: [],
      warnings: [],
    });
    expect(
      validateMediaForPlatform({ ...bare, width: 100, height: null }, PostType.FeedImage).errors,
    ).toEqual(['x: 100px de largura — o mínimo é 320px.']);
    expect(
      validateMediaForPlatform(
        video(30, { durationMs: null, width: null, height: null }),
        PostType.Reel,
      ),
    ).toEqual({
      errors: [],
      warnings: [],
    });
  });

  it('Story não tem a faixa de proporção do feed; avisa fora de 9:16 (MIDIA-044, MIDIA-045, MIDIA-134)', () => {
    const vertical = image({ width: 1080, height: 1920 });
    expect(validateMediaForPlatform(vertical, PostType.FeedImage).errors[0]).toContain(
      'proporção 9:16 fora do aceito',
    );
    expect(validateMediaForPlatform(vertical, PostType.Carousel).errors[0]).toContain(
      'proporção 9:16',
    );
    expect(validateMediaForPlatform(vertical, PostType.Story)).toEqual({
      errors: [],
      warnings: [],
    });
    expect(validateMediaForPlatform(image(), PostType.Story)).toEqual({
      errors: [],
      warnings: ['imagem.jpg: Stories ficam melhores em 9:16; esta mídia está em 4:5.'],
    });
  });

  it('vídeo: MIME fora de MP4/MOV e acima de 100 MB (MIDIA-046, MIDIA-047, MIDIA-135, MIDIA-136)', () => {
    expect(
      validateMediaForPlatform(video(30, { mimeType: 'video/webm' }), PostType.Reel).errors,
    ).toEqual(['video.mp4: o Instagram aceita apenas MP4 e MOV em vídeo.']);
    expect(
      validateMediaForPlatform(video(30, { sizeBytes: 150 * 1024 * 1024 }), PostType.Reel).errors,
    ).toEqual(['video.mp4: 150,0 MB — o limite para vídeo é 100 MB.']);
    expect(
      validationPasses(
        validateMediaForPlatform(video(30, { mimeType: 'video/quicktime' }), PostType.Reel),
      ),
    ).toBe(true);
  });

  it('limite de duração por tipo: Reel 90, Story 60, os demais 3600; mínimo de 3 s só no vídeo de feed (MIDIA-048, MIDIA-049, MIDIA-249)', () => {
    expect(validationPasses(validateMediaForPlatform(video(90), PostType.Reel))).toBe(true);
    expect(validationPasses(validateMediaForPlatform(video(60), PostType.Story))).toBe(true);
    expect(validateMediaForPlatform(video(3601), PostType.FeedVideo).errors).toEqual([
      'video.mp4: 3601s de duração — o limite para Vídeo no feed é 3600s.',
    ]);
    // Vídeo em "Imagem no feed": regras de vídeo com o rótulo do tipo.
    expect(validateMediaForPlatform(video(4000), PostType.FeedImage).errors).toEqual([
      'video.mp4: 4000s de duração — o limite para Imagem no feed é 3600s.',
    ]);
    expect(validationPasses(validateMediaForPlatform(video(1), PostType.Carousel))).toBe(true);
  });

  it('vídeo não passa por largura mínima nem pela faixa do feed (MIDIA-390)', () => {
    const odd = video(30, { width: 200, height: 1200 });
    expect(validationPasses(validateMediaForPlatform(odd, PostType.FeedVideo))).toBe(true);
    expect(
      validationPasses(
        validateMediaForPlatform(video(30, { width: 3000, height: 1000 }), PostType.Carousel),
      ),
    ).toBe(true);
    expect(
      validateMediaForPlatform(video(30, { width: 1080, height: 1920 }), PostType.Story).warnings,
    ).toEqual([]);
  });

  it('proporção em texto (MIDIA-052) e tamanho em MB (MIDIA-053)', () => {
    expect(ratioLabel(1)).toBe('1:1');
    expect(ratioLabel(0.8)).toBe('4:5');
    expect(ratioLabel(0.5625)).toBe('9:16');
    expect(ratioLabel(1.7778)).toBe('16:9');
    expect(ratioLabel(1.91)).toBe('1.91:1');
    expect(ratioLabel(0.75)).toBe('3:4');
    expect(ratioLabel(3.2)).toBe('3,20:1');
    expect(megabytesLabel(12 * 1024 * 1024)).toBe('12,0 MB');
    expect(megabytesLabel(1_153_434)).toBe('1,1 MB');
  });

  it('textos perto do limite dizem a verdade (decisão de MIDIA-347)', () => {
    // 1080×1366 (0,7906): o Laravel dizia "proporção 4:5 fora do aceito".
    expect(
      validateMediaForPlatform(image({ width: 1080, height: 1366 }), PostType.FeedImage).errors,
    ).toEqual([
      'imagem.jpg: proporção 0,79:1 fora do aceito pelo feed (entre 4:5 e 1.91:1). Recorte antes de agendar.',
    ]);
    expect(
      validateMediaForPlatform(image({ width: 1920, height: 1000 }), PostType.FeedImage).errors[0],
    ).toContain('proporção 1,92:1 fora');
    // Reel de 90,5 s: o Laravel dizia "90s de duração — o limite é 90s".
    expect(validateMediaForPlatform(video(90.5), PostType.Reel).errors).toEqual([
      'video.mp4: 90,5s de duração — o limite para Reel é 90s.',
    ]);
    expect(validateMediaForPlatform(video(2.96), PostType.FeedVideo).errors).toEqual([
      'video.mp4: 2,9s — vídeo de feed precisa de ao menos 3s.',
    ]);
    expect(secondsLabel(90.04, 'up')).toBe('90,1s');
    expect(secondsLabel(120, 'up')).toBe('120s');
  });

  it('post inteiro: sem mídia, acima do máximo, Story em conta Creator e cada mídia (MIDIA-054, MIDIA-140)', () => {
    expect(
      validatePostMediaForPlatform({ type: PostType.FeedImage, media: [], accountType: null }),
    ).toEqual({
      errors: ['Adicione ao menos uma mídia: o Instagram não publica post só com texto.'],
      warnings: [],
    });
    expect(
      validatePostMediaForPlatform({
        type: PostType.FeedImage,
        media: [image(), image()],
        accountType: null,
      }).errors,
    ).toEqual(['Imagem no feed aceita no máximo 1 mídia.']);
    const eleven = Array.from({ length: 11 }, () => image());
    expect(
      validatePostMediaForPlatform({ type: PostType.Carousel, media: eleven, accountType: null })
        .errors,
    ).toEqual(['Carrossel aceita no máximo 10 itens.']);
    expect(
      validatePostMediaForPlatform({
        type: PostType.Story,
        media: [image({ width: 1080, height: 1920 })],
        accountType: AccountType.Creator,
      }).errors,
    ).toEqual([
      'Stories por API exigem conta Business. Esta conta é Creator — troque o tipo do post ou a conta.',
    ]);
    const merged = validatePostMediaForPlatform({
      type: PostType.Carousel,
      media: [image(), image({ filename: 'gif.gif', mimeType: 'image/gif' })],
      accountType: AccountType.Business,
    });
    expect(merged.errors).toEqual(['gif.gif: o Instagram aceita apenas JPEG e PNG em imagens.']);
  });
});
