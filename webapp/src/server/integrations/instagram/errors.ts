import 'server-only';
import { scrubSecrets } from '@/server/lib/secret-mask';
import { cleanMultilineText, cleanSingleLineText } from '@/shared/rules/text';

/**
 * Erro de domínio da Graph API do Instagram (`InstagramApiException.php`, INSTAGRAM-137 a
 * INSTAGRAM-145, INSTAGRAM-208, INSTAGRAM-209).
 *
 * `isPermanent()` é o que o motor de publicação (passo C2) e a renovação de tokens usam para
 * decidir entre nova tentativa (transitório) e alerta acionável sem repetir (permanente):
 *
 * - permanente: 190 (token inválido/expirado), 10 (permissão negada), 100 (parâmetro
 *   inválido), 24 e 36 (mídia recusada) — fora de HTTP 5xx;
 * - transitório: 1, 2, 4, 17, 32, 613, qualquer HTTP ≥ 500, falha de rede (inclusive o
 *   orçamento de tempo esgotado), resposta malformada e código desconhecido.
 *
 * A classificação vem só da tabela de códigos e do status HTTP, nunca do `is_transient` que a
 * Meta manda (INSTAGRAM-362). Toda mensagem passa pela remoção de segredos (token, segredo do
 * app, code) — e o `error_user_msg` também (INSTAGRAM-387: no Laravel ele ia cru para o
 * `last_error`, o e-mail de falha e o alerta do callback).
 *
 * **Texto de terceiros limpo num ponto só:** a mensagem, o `error_user_msg`, o tipo e o trace
 * perdem o NUL, os demais controles e os de direção aqui no construtor (`cleanMultilineText` /
 * `cleanSingleLineText`). Eles vão para `last_error`, `notifications`, `publish_logs` e o
 * aviso de retorno; o Postgres recusa o NUL em `text` e o `\u0000` em `jsonb` (22021/22P05),
 * e um NUL da Meta derrubaria a renovação inteira (as contas seguintes ficariam sem renovar).
 */

export const PERMANENT_CODES: readonly number[] = Object.freeze([190, 10, 100, 24, 36]);
export const RATE_LIMIT_CODES: readonly number[] = Object.freeze([4, 17, 32, 613]);
export const TRANSIENT_CODES: readonly number[] = Object.freeze([1, 2, 4, 17, 32, 613]);

/**
 * Nome estável do erro interno de orçamento esgotado na mensagem técnica (no Laravel, o nome
 * da classe PHP `App\Services\Integrations\Instagram\BudgetExhausted`, INSTAGRAM-145).
 */
export const BUDGET_EXHAUSTED_NAME = 'OrcamentoDeTempoEsgotado';
/** Nome estável da falha de conexão (no Laravel, `ConnectionException` do Guzzle). */
export const CONNECTION_FAILURE_NAME = 'FalhaDeConexao';
/** Nome estável do tempo limite de uma chamada estourado. */
export const TIMEOUT_FAILURE_NAME = 'TempoLimiteEsgotado';

export const INSTAGRAM_ACTIONABLE_MESSAGES = Object.freeze({
  network:
    'Não foi possível falar com o Instagram agora. Verifique a conexão e tente de novo em alguns minutos.',
  tokenInvalid:
    'O Instagram não reconhece mais o acesso desta conta. Clique em "Reconectar" e autorize novamente.',
  permissionDenied:
    'A conta do Instagram não concedeu as permissões necessárias. Reconecte e aceite todas as permissões pedidas.',
  rateLimit:
    'O Instagram limitou temporariamente as chamadas desta conta. Aguarde cerca de uma hora e tente de novo.',
  mediaRejected:
    'O Instagram recusou a mídia enviada. Confira formato, proporção e duração e envie um arquivo novo.',
  unstable: 'O Instagram está instável no momento. Tente de novo em alguns minutos.',
});

/** O orçamento de tempo do callback acabou antes da próxima chamada (interno ao cliente). */
export class BudgetExhaustedError extends Error {
  constructor() {
    super('O Instagram demorou demais para responder às chamadas anteriores.');
    this.name = BUDGET_EXHAUSTED_NAME;
  }
}

export interface InstagramApiErrorFields {
  apiCode?: number | null;
  apiSubcode?: number | null;
  apiType?: string | null;
  httpStatus?: number | null;
  traceId?: string | null;
  userMessage?: string | null;
  network?: boolean;
}

type Secrets = ReadonlyArray<string | null | undefined>;

function intOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return Number.parseInt(value, 10);
  }
  return null;
}

function textOrNull(value: unknown): string | null {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return null;
}

export class InstagramApiError extends Error {
  readonly apiCode: number | null;
  readonly apiSubcode: number | null;
  readonly apiType: string | null;
  readonly httpStatus: number | null;
  readonly traceId: string | null;
  /** `error_user_msg` da Meta, já sem segredos (vai para o `last_error` e para a tela). */
  readonly userMessage: string | null;
  readonly network: boolean;

  constructor(message: string, fields: InstagramApiErrorFields = {}, secrets: Secrets = []) {
    super(cleanMultilineText(scrubSecrets(message, secrets)));
    this.name = 'InstagramApiError';
    this.apiCode = fields.apiCode ?? null;
    this.apiSubcode = fields.apiSubcode ?? null;
    this.apiType =
      fields.apiType === null || fields.apiType === undefined
        ? null
        : cleanSingleLineText(fields.apiType);
    this.httpStatus = fields.httpStatus ?? null;
    this.traceId =
      fields.traceId === null || fields.traceId === undefined
        ? null
        : cleanSingleLineText(fields.traceId);
    this.userMessage =
      fields.userMessage === null || fields.userMessage === undefined
        ? null
        : cleanMultilineText(scrubSecrets(fields.userMessage, secrets));
    this.network = fields.network ?? false;
  }

  /**
   * A partir do corpo `{"error": {...}}` da Graph API (só `message`, `code`, `error_subcode`,
   * `type`, `fbtrace_id` e `error_user_msg` são lidos). Corpo em outro formato vira "HTTP
   * {status} sem corpo de erro reconhecível", sem código (transitório, INSTAGRAM-386).
   */
  static fromResponse(status: number, body: unknown, secrets: Secrets = []): InstagramApiError {
    const raw =
      body !== null && typeof body === 'object' && 'error' in body
        ? (body as { error: unknown }).error
        : null;
    const error =
      raw !== null && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const apiMessage = textOrNull(error.message);
    const message =
      apiMessage === null || apiMessage === ''
        ? `HTTP ${status} sem corpo de erro reconhecível`
        : apiMessage;
    return new InstagramApiError(
      `Instagram API: ${message}`,
      {
        apiCode: intOrNull(error.code),
        apiSubcode: intOrNull(error.error_subcode),
        apiType: textOrNull(error.type),
        httpStatus: status,
        traceId: textOrNull(error.fbtrace_id),
        userMessage: textOrNull(error.error_user_msg),
      },
      secrets,
    );
  }

  /**
   * Falha de rede. A causa **não** vai como `cause`: a mensagem do `fetch` pode trazer a URL
   * inteira, com `access_token` e `client_secret` na query (INSTAGRAM-208, INSTAGRAM-241).
   */
  static network(kind: string, detail: string, secrets: Secrets = []): InstagramApiError {
    return new InstagramApiError(
      `Falha de rede ao falar com o Instagram (${kind}): ${detail}`,
      { network: true },
      secrets,
    );
  }

  /** Resposta que não tem o formato esperado ("/me sem id", "campo access_token ausente"...). */
  static malformed(detail: string, secrets: Secrets = []): InstagramApiError {
    return new InstagramApiError(`Resposta inesperada do Instagram: ${detail}`, {}, secrets);
  }

  /** Erro permanente só se resolve com ação humana (reconectar, trocar a mídia). */
  isPermanent(): boolean {
    return isPermanentInstagramError(this);
  }

  isTransient(): boolean {
    return !this.isPermanent();
  }

  isRateLimit(): boolean {
    return this.apiCode !== null && RATE_LIMIT_CODES.includes(this.apiCode);
  }

  /** Token inválido, expirado ou revogado: a conta precisa ser reconectada. */
  isTokenInvalid(): boolean {
    return this.apiCode === 190;
  }

  isPermissionDenied(): boolean {
    return this.apiCode === 10;
  }

  /** Mensagem em pt-BR que diz o que aconteceu e o que fazer, sem token nem detalhe técnico. */
  actionableMessage(): string {
    return instagramActionableMessage(this);
  }
}

/** Classificação permanente × transitória (INSTAGRAM-209), testável sem a classe. */
export function isPermanentInstagramError(error: InstagramApiErrorFields): boolean {
  if (error.network === true) {
    return false;
  }
  if (error.httpStatus !== null && error.httpStatus !== undefined && error.httpStatus >= 500) {
    return false;
  }
  const code = error.apiCode ?? null;
  if (code !== null) {
    if (PERMANENT_CODES.includes(code)) {
      return true;
    }
    if (TRANSIENT_CODES.includes(code)) {
      return false;
    }
  }
  // Sem código conhecido: transitório, para o backoff ter a chance de resolver.
  return false;
}

/**
 * `actionableMessage()` (INSTAGRAM-137 a INSTAGRAM-144, INSTAGRAM-356), na ordem do Laravel:
 * rede, 190, 10, rate limit, 24/36, 100, HTTP ≥ 500, o resto. No código 100, um
 * `error_user_msg` vazio sai como "()" (o `??` do PHP só troca nulo); no caso padrão, vazio
 * não ganha sufixo (o PHP testa por valor verdadeiro).
 */
export function instagramActionableMessage(error: InstagramApiErrorFields): string {
  const code = error.apiCode ?? null;
  const userMessage = error.userMessage ?? null;
  if (error.network === true) return INSTAGRAM_ACTIONABLE_MESSAGES.network;
  if (code === 190) return INSTAGRAM_ACTIONABLE_MESSAGES.tokenInvalid;
  if (code === 10) return INSTAGRAM_ACTIONABLE_MESSAGES.permissionDenied;
  if (code !== null && RATE_LIMIT_CODES.includes(code))
    return INSTAGRAM_ACTIONABLE_MESSAGES.rateLimit;
  if (code === 24 || code === 36) return INSTAGRAM_ACTIONABLE_MESSAGES.mediaRejected;
  if (code === 100) {
    return `O Instagram recusou os dados enviados (${userMessage ?? 'parâmetro inválido'}). Revise a mídia e a legenda.`;
  }
  if (error.httpStatus !== null && error.httpStatus !== undefined && error.httpStatus >= 500) {
    return INSTAGRAM_ACTIONABLE_MESSAGES.unstable;
  }
  const suffix =
    userMessage !== null && userMessage !== '' && userMessage !== '0' ? `: ${userMessage}` : '';
  return `O Instagram devolveu um erro inesperado${suffix}. Tente de novo; se persistir, reconecte a conta.`;
}
