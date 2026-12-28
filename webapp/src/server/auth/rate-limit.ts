import 'server-only';
import { randomBytes } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import type { Redis } from 'ioredis';
import { getRedis, whenRedisReady } from '@/server/jobs/queues';
import { sha256Hex } from '@/server/lib/crypto';
import { getEnv } from '@/server/lib/env';
import { RateLimitedError, ServiceUnavailableError } from '@/server/lib/errors';

/**
 * Limite de tentativas no Redis com **janela deslizante**: cada tentativa é
 * um item de um sorted set (pontuação = instante em ms); só contam as dos
 * últimos `windowMs`. Diferente do `RateLimiter` do Laravel (janela fixa que
 * zera 60 s depois da primeira falha, AUTH-004): aqui a 5ª falha só sai da
 * conta 1 minuto depois dela mesma — decisão registrada em
 * docs/ARQUITETURA.md, seção 4.1.
 *
 * Chave no Redis: `<REDIS_PREFIX>:rl:<limite>:<sha256 da chave>` (o e-mail e
 * o IP não ficam em claro no Redis).
 *
 * Redis fora do ar ou lento (conexão não pronta em 2 s, ou comando sem
 * resposta em 2 s, `commandTimeout` da conexão): `ServiceUnavailableError`
 * (503), e a tentativa recusada não é registrada depois, quando o Redis
 * volta. A falha é fechada — sem Redis não há login nem as demais ações
 * limitadas, em vez de seguir sem proteção contra força bruta
 * (docs/ARQUITETURA.md, seção 4.1).
 */

export interface RateLimit {
  /** Nome curto, parte da chave no Redis. */
  name: string;
  max: number;
  windowMs: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Limites da aplicação (AUTH-004, AUTH-094 a AUTH-096). Os tetos por IP
 * usam chave por rota + IP — no Laravel o `throttle` sem nome somava todas
 * as rotas no mesmo contador por IP (AUTH-095); aqui cada rota tem o seu.
 */
export const RATE_LIMITS = Object.freeze({
  /** Falhas de login por e-mail+IP: a 6ª tentativa é barrada, mesmo com a senha certa. */
  loginFailures: { name: 'login', max: 5, windowMs: MINUTE },
  /** Teto largo de requisições de login por IP. */
  loginRequests: { name: 'login-ip', max: 20, windowMs: MINUTE },
  forgotPassword: { name: 'forgot-password-ip', max: 5, windowMs: MINUTE },
  resetPassword: { name: 'reset-password-ip', max: 5, windowMs: MINUTE },
  acceptInvitation: { name: 'accept-invitation-ip', max: 5, windowMs: MINUTE },
  firstAccess: { name: 'first-access-ip', max: 5, windowMs: MINUTE },
  /** Link mágico de aprovação: 10 requisições por hora por IP. */
  magicLink: { name: 'magic-link-ip', max: 10, windowMs: HOUR },
  /**
   * Convites (e reenvios) por usuário: 30 por hora. No Laravel não havia
   * limite (AUTH-328), mas lá só owner/admin convidavam; aqui o gestor
   * também convida, e cada convite manda um e-mail e responde se o endereço
   * pode ser convidado (B-02, ARQUITETURA §5.1).
   */
  invite: { name: 'invite-user', max: 30, windowMs: HOUR },
  /**
   * Webhook do Instagram: só as tentativas **recusadas** (token de verificação ou assinatura
   * inválidos) contam, por IP. Entrega com assinatura válida nunca é barrada (§10; no Laravel
   * não havia limite, INSTAGRAM-370): acima do teto, a recusa vira 429 e o log para de
   * repetir o aviso.
   */
  webhookRejected: { name: 'webhook-rejected-ip', max: 30, windowMs: MINUTE },
  /**
   * "Gerar PDF" por usuário: 10 a cada 10 minutos. Cada pedido sobe um Chromium no worker; no
   * Laravel não havia limite (METRICAS-295). Pedido repetido de um mês em andamento não gera
   * outro, mas conta aqui.
   */
  reportGenerate: { name: 'report-generate', max: 10, windowMs: 10 * MINUTE },
  /**
   * "Tentar de novo" dos jobs falhados (Configurações, §29), por usuário: 30 em 10 min. Cada
   * clique devolve um job à fila; no Laravel não havia limite.
   */
  failedJobRetry: { name: 'failed-job-retry', max: 30, windowMs: 10 * MINUTE },
  /**
   * Exportação LGPD do cliente (§30), por usuário: 5 a cada 10 minutos. Cada uma lê todo o
   * cliente e segura uma conexão do banco enquanto o .zip sai; no Laravel não havia limite.
   */
  clientExport: { name: 'client-export', max: 5, windowMs: 10 * MINUTE },
  /**
   * Prévia da marca d'água de uma galeria (ESPEC-FASES-2-4, F.8.4), por usuário: 30 a cada 10
   * minutos. Cada prévia decodifica uma foto e monta a marca com o sharp na hora, sem gravar.
   */
  watermarkPreview: { name: 'watermark-preview', max: 30, windowMs: 10 * MINUTE },
  /*
   * Galeria pelo link e no portal (ESPEC-FASES-2-4, F.8.4; convenção de A.4: `<area>Page`,
   * `<area>Action`). As imagens não passam pelo Redis (só a sessão do cookie é conferida).
   */
  /** GET da página `/galeria/<token>` por IP: 120 a cada 10 minutos. */
  galleryPage: { name: 'gallery-page-ip', max: 120, windowMs: 10 * MINUTE },
  /** "Ver as fotos"/"Entrar" por IP: 30 a cada 10 minutos. */
  galleryEnter: { name: 'gallery-enter-ip', max: 30, windowMs: 10 * MINUTE },
  /**
   * PIN por pessoa (link): 5 palpites a cada 15 minutos, reservados antes de conferir (o acerto
   * devolve a vaga). Com a trava de 10 erros seguidos, no máximo 10 palpites em 10⁶ antes de a
   * agência intervir.
   */
  galleryPin: { name: 'gallery-pin', max: 5, windowMs: 15 * MINUTE },
  /** PIN por IP (todas as galerias): 20 palpites por hora. */
  galleryPinIp: { name: 'gallery-pin-ip', max: 20, windowMs: HOUR },
  /** Coração, sugestão e pedido de ajuste por pessoa: 600 a cada 10 minutos. */
  galleryAction: { name: 'gallery-action', max: 600, windowMs: 10 * MINUTE },
  /** "Enviar minha escolha" por pessoa: 10 por hora. */
  gallerySubmit: { name: 'gallery-submit', max: 10, windowMs: HOUR },
  /** Download de foto liberada por pessoa: 600 por hora. */
  galleryDownload: { name: 'gallery-download', max: 600, windowMs: HOUR },
  /** Pedido do .zip por galeria: 5 por hora. */
  galleryZip: { name: 'gallery-zip', max: 5, windowMs: HOUR },
  /*
   * Código por e-mail (ESPEC-FASES-2-4, A.5; passo C2), compartilhado pelas áreas: envio por alvo
   * (link, signatário ou desafio do portal), por e-mail e por IP, e conferência por IP. Reservados
   * antes do trabalho (`reserveOtpSendLimits`); a validação que falha devolve as vagas.
   */
  /** Envio de código por alvo: 3 a cada 15 minutos. */
  otpSendLink: { name: 'otp-send-link', max: 3, windowMs: 15 * MINUTE },
  /** Envio de código por e-mail: 6 por hora. */
  otpSendEmail: { name: 'otp-send-email', max: 6, windowMs: HOUR },
  /** Envio de código por IP: 10 por hora. */
  otpSendIp: { name: 'otp-send-ip', max: 10, windowMs: HOUR },
  /** Conferência de código por IP: 20 a cada 15 minutos. */
  otpVerifyIp: { name: 'otp-verify-ip', max: 20, windowMs: 15 * MINUTE },
  /*
   * Comercial (ESPEC-FASES-2-4, G.8, item 3; passo C2): páginas e ações dos links de orçamento e
   * contrato, verificação pública, envio do orçamento, código da agência e anexos.
   */
  /** Abrir `/orcamento/<token>` e `/contrato/<token>` por IP: 60 por hora. */
  commercialLinkIp: { name: 'commercial-link-ip', max: 60, windowMs: HOUR },
  /** Requisições por link (página e ações): 120 por hora. */
  commercialLinkPerLink: { name: 'commercial-link', max: 120, windowMs: HOUR },
  /** CPF digitado para conferir o do signatário, por link: 5 por hora. */
  documentConfirmLink: { name: 'document-confirm-link', max: 5, windowMs: HOUR },
  /** "Pedir ajuste", "Não vou seguir" e "Pedir versão atualizada" por link: 5 por dia. */
  commercialPublicAction: { name: 'commercial-public-action', max: 5, windowMs: 24 * HOUR },
  /** "Enviar orçamento" por usuário: 30 a cada 10 minutos. */
  quoteSend: { name: 'quote-send', max: 30, windowMs: 10 * MINUTE },
  /** Código da assinatura pela agência, por usuário: 5 por hora. */
  agencyOtp: { name: 'agency-otp', max: 5, windowMs: HOUR },
  /** Anexos do comercial (`/api/anexos/enviar`) por usuário: 20 por hora. */
  commercialUpload: { name: 'commercial-upload', max: 20, windowMs: HOUR },
  /** `/verificar/<código>` por IP: 30 por hora. */
  verifyDocumentIp: { name: 'verify-document-ip', max: 30, windowMs: HOUR },
  /*
   * Contrato (ESPEC-FASES-2-4, G.5.5; passo C7a): "Lembrar signatário", 3 por dia por signatário.
   */
  /** "Lembrar signatário" por signatário: 3 por dia. */
  contractRemindSigner: { name: 'contract-remind-signer', max: 3, windowMs: 24 * HOUR },
  /*
   * Financeiro (ESPEC-FASES-2-4, H.9; passos F4-3 e F4-4): arquivos do título e da nota e a senha
   * da troca da chave Pix.
   */
  /** Arquivos do financeiro (`/api/anexos/enviar`, alvos `finance_*`) por usuário: 60 por hora. */
  financeUpload: { name: 'finance-upload', max: 60, windowMs: HOUR },
  /** "Salvar chave Pix" (confere a senha) por usuário: 5 a cada 15 minutos. */
  financePixKey: { name: 'finance-pix-key', max: 5, windowMs: 15 * MINUTE },
  /*
   * Cobrança (ESPEC-FASES-2-4, H.9; passo F4-6): a página `/pagar/<token>` por IP e por link, o
   * "Já paguei" por link e por IP, e o envio da cobrança por e-mail por título.
   */
  /** Abrir `/pagar/<token>` (página e arquivos) por IP: 60 por hora. */
  chargePageIp: { name: 'charge-page-ip', max: 60, windowMs: HOUR },
  /** Requisições por link de cobrança (página, arquivos e "Já paguei"): 120 por hora. */
  chargePagePerLink: { name: 'charge-page-link', max: 120, windowMs: HOUR },
  /** "Já paguei" por link (ou por título no portal): 3 por hora. */
  chargePayerNotice: { name: 'charge-payer-notice', max: 3, windowMs: HOUR },
  /** "Já paguei" por IP: 20 por hora. */
  chargePayerNoticeIp: { name: 'charge-payer-notice-ip', max: 20, windowMs: HOUR },
  /** "Enviar por e-mail" (folha Cobrar) por título: 10 por hora. */
  chargeEmail: { name: 'charge-email', max: 10, windowMs: HOUR },
  /*
   * Pedidos de material (ESPEC-FASE-5, FA.4 com a revisão adversarial; trilha A2): proteção do disco
   * contra o envio em massa pelo portal (além dos 30 arquivos por item e 200 arquivos/5 GB por pedido).
   */
  /** Arquivos enviados a itens de pedido (`?pedido=`) por pessoa: 50 por hora. */
  materialUpload: { name: 'material-upload', max: 50, windowMs: HOUR },
  /*
   * Comentário avulso pelo link mágico (ESPEC-FASE-5, V-D12; trilha V): limites próprios, fora dos
   * 10 por hora da abertura do link (o comentário não gasta uso do link; uma sessão de revisão de
   * vídeo tem muitos comentários).
   */
  /** Comentários pelo link por IP: 60 por hora. */
  magicLinkComment: { name: 'magic-link-comment-ip', max: 60, windowMs: HOUR },
  /** Comentários por link: 100 por dia. */
  magicLinkCommentPerLink: { name: 'magic-link-comment-link', max: 100, windowMs: 24 * HOUR },
} satisfies Record<string, RateLimit>);

export interface RateLimitState {
  /** Tentativas contadas na janela atual. */
  attempts: number;
  /** Quantas ainda cabem antes do bloqueio. */
  remaining: number;
  limited: boolean;
  /** Segundos até caber mais uma tentativa (0 se não está bloqueado). */
  retryAfterSeconds: number;
}

interface Options {
  now?: number;
  redis?: Redis;
}

export function rateLimitKey(limit: RateLimit, key: string): string {
  return `${getEnv().REDIS_PREFIX}:rl:${limit.name}:${sha256Hex(key)}`;
}

/** Expande um IPv6 (com `::`) nos 8 grupos de 16 bits, ou `null` se inválido. */
function expandIpv6(address: string): number[] | null {
  let text = address;
  // IPv4 embutido no fim (`::ffff:1.2.3.4`) vira dois grupos hexadecimais.
  const lastColon = text.lastIndexOf(':');
  const embedded = text.slice(lastColon + 1);
  if (isIPv4(embedded)) {
    const [a = 0, b = 0, c = 0, d = 0] = embedded.split('.').map(Number);
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) {
    return null;
  }
  const parse = (part: string | undefined) =>
    part === undefined || part === '' ? [] : part.split(':').map((g) => Number.parseInt(g, 16));
  const left = parse(halves[0]);
  const right = parse(halves[1]);
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) {
    return null;
  }
  const groups = [
    ...left,
    ...new Array<number>(halves.length === 1 ? 0 : missing).fill(0),
    ...right,
  ];
  return groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/**
 * IP como entra nas chaves de limite: IPv4 como está; IPv6 cortado no
 * prefixo /64 (quem tem um /64 troca de endereço à vontade e fugiria dos
 * limites por IP); IPv4 mapeado em IPv6 (`::ffff:1.2.3.4`) vira o IPv4.
 */
export function rateLimitIp(ip: string): string {
  const address = ip.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!isIPv6(address)) {
    return ip;
  }
  const groups = expandIpv6(address);
  if (groups === null) {
    return ip;
  }
  const isMappedV4 = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  if (isMappedV4) {
    const [hi = 0, lo = 0] = groups.slice(6);
    return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(':')}::/64`;
}

/** Chave do limite de login: e-mail em minúsculas, sem acentos, + IP (/64 no IPv6; AUTH-203). */
export function loginThrottleKey(email: string, ip: string): string {
  const normalized = email.trim().toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  return `${normalized}|${rateLimitIp(ip)}`;
}

// Descarta o que saiu da janela e devolve [quantidade, pontuação do item que
// precisa vencer para liberar uma vaga] (ou -1 se ainda há vaga).
const INSPECT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
local count = redis.call('ZCARD', KEYS[1])
local max = tonumber(ARGV[3])
if count >= max then
  local item = redis.call('ZRANGE', KEYS[1], count - max, count - max, 'WITHSCORES')
  return {count, item[2]}
end
return {count, '-1'}
`;

// Registra uma tentativa sem conferir o limite (falha de login).
const HIT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[3])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return redis.call('ZCARD', KEYS[1])
`;

// Confere e registra numa operação atômica (tetos por requisição). Tentativa
// barrada não conta, como no `throttle` do Laravel.
const CONSUME = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
local count = redis.call('ZCARD', KEYS[1])
local max = tonumber(ARGV[3])
if count >= max then
  local item = redis.call('ZRANGE', KEYS[1], count - max, count - max, 'WITHSCORES')
  return {0, count, item[2]}
end
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return {1, count + 1, '-1'}
`;

/**
 * Executa um comando no Redis convertendo a falha em 503 (falha fechada).
 * Espera a conexão ficar pronta (até 2 s) antes de mandar o comando: a
 * conexão não guarda comando para depois, então uma tentativa que recebeu
 * 503 não conta quando o Redis volta.
 */
async function redisCall<T>(redis: Redis, fn: () => Promise<T>): Promise<T> {
  try {
    await whenRedisReady(redis);
    return await fn();
  } catch (error) {
    if (error instanceof ServiceUnavailableError) {
      throw error;
    }
    throw new ServiceUnavailableError(undefined, { cause: error });
  }
}

function member(now: number): string {
  return `${now}-${randomBytes(6).toString('hex')}`;
}

function retryAfter(blockingScore: string, limit: RateLimit, now: number): number {
  const score = Number(blockingScore);
  if (!Number.isFinite(score) || score < 0) {
    return 0;
  }
  return Math.max(1, Math.ceil((score + limit.windowMs - now) / 1000));
}

function state(limit: RateLimit, attempts: number, blockingScore: string, now: number) {
  const retryAfterSeconds = retryAfter(blockingScore, limit, now);
  return {
    attempts,
    remaining: Math.max(0, limit.max - attempts),
    limited: retryAfterSeconds > 0,
    retryAfterSeconds,
  } satisfies RateLimitState;
}

/** Estado atual do limite, sem registrar tentativa. */
export async function inspectRateLimit(
  limit: RateLimit,
  key: string,
  options: Options = {},
): Promise<RateLimitState> {
  const now = options.now ?? Date.now();
  const redis = options.redis ?? getRedis();
  const [count, score] = (await redisCall(redis, () =>
    redis.eval(INSPECT, 1, rateLimitKey(limit, key), now, limit.windowMs, limit.max),
  )) as [number, string];
  return state(limit, Number(count), String(score), now);
}

/** Registra uma tentativa (ex.: falha de login) e devolve quantas há na janela. */
export async function hitRateLimit(
  limit: RateLimit,
  key: string,
  options: Options = {},
): Promise<number> {
  const now = options.now ?? Date.now();
  const redis = options.redis ?? getRedis();
  const count = await redisCall(redis, () =>
    redis.eval(HIT, 1, rateLimitKey(limit, key), now, limit.windowMs, member(now)),
  );
  return Number(count);
}

/** Zera o limite (login bem-sucedido). */
export async function clearRateLimit(
  limit: RateLimit,
  key: string,
  options: Options = {},
): Promise<void> {
  const redis = options.redis ?? getRedis();
  await redisCall(redis, () => redis.del(rateLimitKey(limit, key)));
}

/** Confere e, se couber, registra a tentativa numa operação só. */
export async function consumeRateLimit(
  limit: RateLimit,
  key: string,
  options: Options = {},
): Promise<RateLimitState> {
  const now = options.now ?? Date.now();
  const redis = options.redis ?? getRedis();
  const [allowed, count, score] = (await redisCall(redis, () =>
    redis.eval(CONSUME, 1, rateLimitKey(limit, key), now, limit.windowMs, limit.max, member(now)),
  )) as [number, number, string];
  if (Number(allowed) === 1) {
    return {
      attempts: Number(count),
      remaining: Math.max(0, limit.max - Number(count)),
      limited: false,
      retryAfterSeconds: 0,
    };
  }
  return state(limit, Number(count), String(score), now);
}

export interface RateLimitReservation extends RateLimitState {
  /**
   * Devolve a vaga reservada (a tentativa deixa de contar). Sem efeito se a
   * reserva foi recusada ou o limite já foi zerado.
   */
  release(): Promise<void>;
}

/**
 * Reserva uma vaga antes de fazer o trabalho limitado (ex.: conferir a
 * senha), numa operação atômica: N tentativas simultâneas não passam todas
 * pela consulta antes de alguém registrar a falha. Recusada → `limited`.
 * Quem chama devolve a vaga (`release`) quando a tentativa não deve contar.
 */
export async function reserveRateLimit(
  limit: RateLimit,
  key: string,
  options: Options = {},
): Promise<RateLimitReservation> {
  const now = options.now ?? Date.now();
  const redis = options.redis ?? getRedis();
  const redisKey = rateLimitKey(limit, key);
  const reserved = member(now);
  const [allowed, count, score] = (await redisCall(redis, () =>
    redis.eval(CONSUME, 1, redisKey, now, limit.windowMs, limit.max, reserved),
  )) as [number, number, string];
  if (Number(allowed) !== 1) {
    return { ...state(limit, Number(count), String(score), now), release: async () => undefined };
  }
  return {
    attempts: Number(count),
    remaining: Math.max(0, limit.max - Number(count)),
    limited: false,
    retryAfterSeconds: 0,
    release: async () => {
      await redisCall(redis, () => redis.zrem(redisKey, reserved));
    },
  };
}

/**
 * Teto por requisição: registra a tentativa ou lança `RateLimitedError` (a
 * interface mostra a mensagem da página 429, AUTH-130). Para teto por IP,
 * passe `rateLimitIp(ip)` como chave.
 */
export async function throttle(
  limit: RateLimit,
  key: string,
  options: Options = {},
): Promise<void> {
  const result = await consumeRateLimit(limit, key, options);
  if (result.limited) {
    throw new RateLimitedError(result.retryAfterSeconds, TOO_MANY_REQUESTS_MESSAGE);
  }
}

/** Texto da página 429 do Laravel (AUTH-130), numa frase só. */
export const TOO_MANY_REQUESTS_MESSAGE =
  'Muitas tentativas em pouco tempo. O sistema limita tentativas seguidas para proteger a sua conta: aguarde um minuto e tente novamente.';
