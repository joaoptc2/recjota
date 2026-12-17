import { AccountType } from '../enums/account-type';
import { PostType } from '../enums/post-type';
import { aspectRatio, formatNumberPtBr, isVideoMime } from './media';

/**
 * Regras de mídia do Instagram (`../app/Services/Media/PlatformMediaValidator.php`,
 * MIDIA-039 a MIDIA-054): reprovam no composer, com a pessoa olhando a tela,
 * em vez de falhar no job de publicação. Lógica pura, usada pelo composer no
 * servidor e no navegador. Erro bloqueia; aviso só informa.
 */

export const PLATFORM_MEDIA_RULES = Object.freeze({
  imageMaxBytes: 8 * 1024 * 1024,
  videoMaxBytes: 100 * 1024 * 1024,
  minWidth: 320,
  /** Feed: de 4:5 (0,8) a 1.91:1. */
  minRatio: 0.8,
  maxRatio: 1.91,
  reelMaxSeconds: 90,
  storyMaxSeconds: 60,
  feedVideoMinSeconds: 3,
  feedVideoMaxSeconds: 3600,
  imageMimes: ['image/jpeg', 'image/png'] as readonly string[],
  videoMimes: ['video/mp4', 'video/quicktime'] as readonly string[],
  /** 9:16 recomendado para Reel e Story (tolerância de 0,05). */
  verticalRatio: 9 / 16,
  verticalTolerance: 0.05,
});

/** O que o validador precisa da mídia (linha de `media_assets` serve). */
export interface PlatformMediaInput {
  filename: string;
  mimeType: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
}

/** `MediaValidationResult` (MIDIA-017). */
export interface MediaValidationResult {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

export function validationPasses(result: MediaValidationResult): boolean {
  return result.errors.length === 0;
}

export function mergeValidation(
  ...results: readonly MediaValidationResult[]
): MediaValidationResult {
  return {
    errors: results.flatMap((result) => result.errors),
    warnings: results.flatMap((result) => result.warnings),
  };
}

export function firstValidationError(result: MediaValidationResult): string | null {
  return result.errors[0] ?? null;
}

/** "12,0 MB" (MIDIA-053). */
export function megabytesLabel(bytes: number): string {
  return `${formatNumberPtBr(bytes / 1_048_576, 1)} MB`;
}

const KNOWN_RATIOS: ReadonlyArray<[label: string, value: number]> = [
  ['1:1', 1.0],
  ['4:5', 0.8],
  ['9:16', 0.5625],
  ['16:9', 1.7778],
  ['1.91:1', 1.91],
  ['3:4', 0.75],
];

/**
 * Proporção em texto (MIDIA-052): as conhecidas pelo nome (tolerância
 * < 0,02), as demais com duas casas ("3,20:1").
 */
export function ratioLabel(ratio: number): string {
  for (const [label, value] of KNOWN_RATIOS) {
    if (Math.abs(ratio - value) < 0.02) {
      return label;
    }
  }
  return `${formatNumberPtBr(ratio, 2)}:1`;
}

/**
 * Proporção reprovada no feed. Diferença do Laravel (MIDIA-347): perto do
 * limite o rótulo de tolerância devolvia o próprio limite ("proporção 4:5
 * fora do aceito... entre 4:5 e 1.91:1" para 1080×1366); aqui, quando o
 * rótulo conhecido seria um dos limites, sai o número com duas casas
 * ("0,79:1").
 */
function rejectedRatioLabel(ratio: number): string {
  const label = ratioLabel(ratio);
  return label === '4:5' || label === '1.91:1' ? `${formatNumberPtBr(ratio, 2)}:1` : label;
}

/**
 * Segundos para as mensagens de duração. Diferença do Laravel (MIDIA-347):
 * lá os segundos eram truncados ("90s de duração — o limite para Reel é
 * 90s" para 90,5 s). Aqui, número inteiro sai sem casa; fracionário sai com
 * uma casa, arredondado para fora do limite (para cima no máximo, para baixo
 * no mínimo): 90,5 s → "90,5s"; 90,04 s → "90,1s"; 2,96 s → "2,9s".
 */
export function secondsLabel(seconds: number, direction: 'up' | 'down'): string {
  if (Number.isInteger(seconds)) {
    return `${seconds}s`;
  }
  const tenths =
    direction === 'up' ? Math.ceil(seconds * 10 - 1e-9) : Math.floor(seconds * 10 + 1e-9);
  return Number.isInteger(tenths / 10) ? `${tenths / 10}s` : `${formatNumberPtBr(tenths / 10, 1)}s`;
}

function imageRules(asset: PlatformMediaInput, type: PostType): MediaValidationResult {
  const rules = PLATFORM_MEDIA_RULES;
  const errors: string[] = [];
  const warnings: string[] = [];
  const name = asset.filename;

  if (asset.mimeType !== null && !rules.imageMimes.includes(asset.mimeType)) {
    errors.push(`${name}: o Instagram aceita apenas JPEG e PNG em imagens.`);
  }
  if (asset.sizeBytes !== null && asset.sizeBytes > rules.imageMaxBytes) {
    errors.push(`${name}: ${megabytesLabel(asset.sizeBytes)} — o limite para imagem é 8 MB.`);
  }
  if (asset.width !== null && asset.width < rules.minWidth) {
    errors.push(`${name}: ${asset.width}px de largura — o mínimo é ${rules.minWidth}px.`);
  }
  const ratio = aspectRatio(asset.width, asset.height);
  if (ratio !== null && type !== PostType.Story) {
    if (ratio < rules.minRatio || ratio > rules.maxRatio) {
      errors.push(
        `${name}: proporção ${rejectedRatioLabel(ratio)} fora do aceito pelo feed (entre 4:5 e 1.91:1). Recorte antes de agendar.`,
      );
    }
  }
  if (
    type === PostType.Story &&
    ratio !== null &&
    Math.abs(ratio - rules.verticalRatio) > rules.verticalTolerance
  ) {
    warnings.push(
      `${name}: Stories ficam melhores em 9:16; esta mídia está em ${ratioLabel(ratio)}.`,
    );
  }
  return { errors, warnings };
}

function videoRules(asset: PlatformMediaInput, type: PostType): MediaValidationResult {
  const rules = PLATFORM_MEDIA_RULES;
  const errors: string[] = [];
  const warnings: string[] = [];
  const name = asset.filename;

  if (asset.mimeType !== null && !rules.videoMimes.includes(asset.mimeType)) {
    errors.push(`${name}: o Instagram aceita apenas MP4 e MOV em vídeo.`);
  }
  if (asset.sizeBytes !== null && asset.sizeBytes > rules.videoMaxBytes) {
    errors.push(`${name}: ${megabytesLabel(asset.sizeBytes)} — o limite para vídeo é 100 MB.`);
  }
  if (asset.durationMs !== null) {
    const seconds = asset.durationMs / 1000;
    const limit =
      type === PostType.Reel
        ? rules.reelMaxSeconds
        : type === PostType.Story
          ? rules.storyMaxSeconds
          : rules.feedVideoMaxSeconds;
    if (seconds > limit) {
      errors.push(
        `${name}: ${secondsLabel(seconds, 'up')} de duração — o limite para ${PostType.label(type)} é ${limit}s.`,
      );
    }
    if (type === PostType.FeedVideo && seconds < rules.feedVideoMinSeconds) {
      errors.push(
        `${name}: ${secondsLabel(seconds, 'down')} — vídeo de feed precisa de ao menos ${rules.feedVideoMinSeconds}s.`,
      );
    }
  }
  // Vídeo não passa por largura mínima nem pela faixa do feed (MIDIA-390).
  const ratio = aspectRatio(asset.width, asset.height);
  if (
    ratio !== null &&
    (type === PostType.Reel || type === PostType.Story) &&
    Math.abs(ratio - rules.verticalRatio) > rules.verticalTolerance
  ) {
    warnings.push(
      `${name}: ${PostType.label(type)} ficam melhores em 9:16; esta mídia está em ${ratioLabel(ratio)}.`,
    );
  }
  return { errors, warnings };
}

/**
 * Regras de uma mídia para o tipo de post (`forAsset`). Vídeo pelo prefixo
 * `video/`; qualquer outro caso, inclusive MIME nulo, segue as regras de
 * imagem (MIDIA-040). Campo ausente pula a regra (MIDIA-051).
 */
export function validateMediaForPlatform(
  asset: PlatformMediaInput,
  type: PostType,
): MediaValidationResult {
  return isVideoMime(asset.mimeType) ? videoRules(asset, type) : imageRules(asset, type);
}

/**
 * O post inteiro (`forPost`, MIDIA-054): sem mídia → erro único; mais itens
 * que o máximo do tipo; Story em conta que não publica Stories; depois cada
 * mídia. Como o `forPost()` do Laravel, ninguém a chama: o composer refaz as
 * checagens do post inteiro com textos próprios em `composerBlockingIssues`
 * (shared/rules/posts.ts), que chama `validateMediaForPlatform` em cada
 * mídia, e o envio recalcula a lista no servidor (`getApprovalReadiness`).
 */
export function validatePostMediaForPlatform(post: {
  type: PostType;
  media: readonly PlatformMediaInput[];
  accountType: AccountType | null;
}): MediaValidationResult {
  if (post.media.length === 0) {
    return {
      errors: ['Adicione ao menos uma mídia: o Instagram não publica post só com texto.'],
      warnings: [],
    };
  }
  const results: MediaValidationResult[] = [];
  const max = PostType.maxMediaItems(post.type);
  if (post.media.length > max) {
    results.push({
      errors: [
        `${PostType.label(post.type)} aceita no máximo ${max} ${max === 1 ? 'mídia' : 'itens'}.`,
      ],
      warnings: [],
    });
  }
  if (
    PostType.requiresBusinessAccount(post.type) &&
    post.accountType !== null &&
    !AccountType.canPublishStories(post.accountType)
  ) {
    results.push({
      errors: [
        'Stories por API exigem conta Business. Esta conta é Creator — troque o tipo do post ou a conta.',
      ],
      warnings: [],
    });
  }
  for (const asset of post.media) {
    results.push(validateMediaForPlatform(asset, post.type));
  }
  return mergeValidation(...results);
}
