import 'server-only';
import { scrubSecrets } from '@/server/lib/secret-mask';
import { CloudProvider } from '@/shared/enums/cloud-provider';

/**
 * Erro de domínio das APIs de nuvem (`CloudApiException.php`, MIDIA-151 a MIDIA-158,
 * MIDIA-238 a MIDIA-240, MIDIA-357). Toda mensagem passa pela remoção de segredos (token,
 * refresh token, segredo do app, `code`): ela vai para o log e, na exceção, para quem chamou.
 *
 * Classificação pelo HTTP e pelo código, como no Laravel: rede, HTTP ≥ 500 e 429 são
 * transitórios; autorização perdida, arquivo sumido e 403 são permanentes; o resto não é
 * permanente. **Divergência de MIDIA-357** (ARQUITETURA, seção 26): o limite de uso da Google
 * chega como HTTP 403 com `error.errors[].reason` `userRateLimitExceeded`/`rateLimitExceeded`/
 * `dailyLimitExceeded`; só para ele o motivo é lido, e o 403 vira transitório com a mensagem do
 * 429 (no Laravel era permanente, com "negou o acesso… Reconecte a conta", e na publicação o
 * post falhava de vez com uma instrução enganosa).
 */

type Secrets = ReadonlyArray<string | null | undefined>;

const AUTHORIZATION_LOST_CODES = new Set([
  'invalid_grant',
  'invalid_token',
  'unauthorized_client',
  'UNAUTHENTICATED',
  'InvalidAuthenticationToken',
]);
const FILE_GONE_CODES = new Set(['itemNotFound', 'NOT_FOUND']);
/** Motivos (`error.errors[].reason`) do limite de uso da Google respondido com HTTP 403. */
const GOOGLE_RATE_LIMIT_REASONS = new Set([
  'userRateLimitExceeded',
  'rateLimitExceeded',
  'dailyLimitExceeded',
]);
/** Tipo da falha de rede quando o orçamento da requisição acaba (como no Instagram). */
export const BUDGET_EXHAUSTED_KIND = 'OrcamentoDeTempoEsgotado';

export interface CloudApiErrorFields {
  httpStatus?: number | null;
  apiCode?: string | null;
  network?: boolean;
  /** 403 da Google com motivo de limite de uso (MIDIA-357): transitório, como o 429. */
  rateLimited?: boolean;
  /**
   * 401/403 vindo do salto redirecionado do download (a URL pré-assinada do OneDrive, que não
   * leva o nosso `Authorization`): não diz nada do nosso token — transitório, sem marcar a
   * conexão (M20; o link temporário costuma ter vencido, e a próxima ida pega outro).
   */
  presignedRejected?: boolean;
}

/** `error.errors[].reason` de limite de uso num 403 da Google (o único motivo lido). */
function isGoogleRateLimit(status: number, error: Record<string, unknown>): boolean {
  if (status !== 403 || !Array.isArray(error.errors)) {
    return false;
  }
  return error.errors.some(
    (item) =>
      item !== null &&
      typeof item === 'object' &&
      GOOGLE_RATE_LIMIT_REASONS.has(String((item as Record<string, unknown>).reason)),
  );
}

function text(value: unknown): string | null {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return null;
}

export class CloudApiError extends Error {
  readonly provider: CloudProvider;
  readonly httpStatus: number | null;
  readonly apiCode: string | null;
  readonly network: boolean;
  readonly rateLimited: boolean;
  readonly presignedRejected: boolean;

  constructor(
    message: string,
    provider: CloudProvider,
    fields: CloudApiErrorFields = {},
    secrets: Secrets = [],
  ) {
    super(scrubSecrets(message, secrets));
    this.name = 'CloudApiError';
    this.provider = provider;
    this.httpStatus = fields.httpStatus ?? null;
    this.apiCode = fields.apiCode ?? null;
    this.network = fields.network ?? false;
    this.rateLimited = fields.rateLimited ?? false;
    this.presignedRejected = fields.presignedRejected ?? false;
  }

  /**
   * A partir do corpo de erro (MIDIA-238): Google `{"error":{"code":403,"message":…,"status":
   * "PERMISSION_DENIED"}}` → código = `status` (senão `code`); OAuth `{"error":"invalid_grant",
   * "error_description":…}` → código = `error`, mensagem = `error_description`; Graph
   * `{"error":{"code":"itemNotFound","message":…}}` → código = `code`. Sem mensagem
   * reconhecível: "HTTP {status} sem corpo de erro reconhecível".
   */
  static fromResponse(
    provider: CloudProvider,
    status: number,
    body: unknown,
    secrets: Secrets = [],
  ): CloudApiError {
    const json =
      body !== null && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const raw = json.error;
    let code: string | null = null;
    let message: string | null = null;
    let rateLimited = false;
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      const error = raw as Record<string, unknown>;
      code = text(error.status) ?? text(error.code);
      message = text(error.message);
      rateLimited = provider === CloudProvider.GoogleDrive && isGoogleRateLimit(status, error);
    } else if (typeof raw === 'string') {
      code = raw;
      message = text(json.error_description) ?? raw;
    }
    if (message === null || message === '') {
      message = `HTTP ${status} sem corpo de erro reconhecível`;
    }
    return new CloudApiError(
      `${CloudProvider.label(provider)}: ${message}`,
      provider,
      { httpStatus: status, apiCode: code, rateLimited },
      secrets,
    );
  }

  /** Falha de rede, sem a causa original (ela traz a URL com o token: MIDIA-238). */
  static network(
    provider: CloudProvider,
    kind: string,
    detail: string,
    secrets: Secrets = [],
  ): CloudApiError {
    return new CloudApiError(
      `Falha de rede ao falar com o ${CloudProvider.label(provider)} (${kind}): ${detail}`,
      provider,
      { network: true },
      secrets,
    );
  }

  /**
   * O orçamento de tempo da requisição do usuário acabou antes da chamada (ou da trava da
   * conexão): transitório, com a mensagem de rede.
   */
  static budgetExhausted(provider: CloudProvider, secrets: Secrets = []): CloudApiError {
    return CloudApiError.network(
      provider,
      BUDGET_EXHAUSTED_KIND,
      `o ${CloudProvider.label(provider)} demorou demais para responder às chamadas anteriores`,
      secrets,
    );
  }

  /** Resposta fora do formato (MIDIA-158): "campo "x" ausente" ou "corpo não é JSON (…)". */
  static malformed(provider: CloudProvider, detail: string, secrets: Secrets = []): CloudApiError {
    return new CloudApiError(
      `Resposta inesperada do ${CloudProvider.label(provider)}: ${detail}`,
      provider,
      {},
      secrets,
    );
  }

  /** Token revogado, consentimento retirado ou refresh vencido: só reconectando (MIDIA-239). */
  isAuthorizationLost(): boolean {
    // A recusa da URL pré-assinada não é do nosso token: reconectar não resolveria.
    if (this.presignedRejected) {
      return false;
    }
    if (this.apiCode !== null && AUTHORIZATION_LOST_CODES.has(this.apiCode)) {
      return true;
    }
    return this.httpStatus === 401;
  }

  /** Arquivo apagado ou acesso a ele removido no provedor (MIDIA-239). */
  isFileGone(): boolean {
    return this.httpStatus === 404 || (this.apiCode !== null && FILE_GONE_CODES.has(this.apiCode));
  }

  /** MIDIA-240. */
  isPermanent(): boolean {
    if (this.network || this.presignedRejected) {
      return false;
    }
    if (this.httpStatus !== null && this.httpStatus >= 500) {
      return false;
    }
    if (this.httpStatus === 429 || this.rateLimited) {
      return false;
    }
    return this.isAuthorizationLost() || this.isFileGone() || this.httpStatus === 403;
  }

  /** Mensagem em pt-BR que diz o que aconteceu e o que fazer, nesta ordem (MIDIA-151 a MIDIA-157). */
  actionableMessage(): string {
    return cloudActionableMessage(this.provider, {
      network: this.network,
      presignedRejected: this.presignedRejected,
      authorizationLost: this.isAuthorizationLost(),
      fileGone: this.isFileGone(),
      // O limite de uso em 403 (MIDIA-357) diz o mesmo que o 429.
      httpStatus: this.rateLimited ? 429 : this.httpStatus,
    });
  }
}

/** A escolha da mensagem acionável, pura (para os testes unitários e a tela). */
export function cloudActionableMessage(
  provider: CloudProvider,
  state: {
    network: boolean;
    presignedRejected?: boolean;
    authorizationLost: boolean;
    fileGone: boolean;
    httpStatus: number | null;
  },
): string {
  const name = CloudProvider.label(provider);
  if (state.network) {
    return `Não foi possível falar com o ${name} agora. Verifique a conexão e tente de novo em alguns minutos.`;
  }
  if (state.presignedRejected === true) {
    return `O ${name} recusou o link temporário de download do arquivo. Tente de novo em alguns minutos; a conexão continua valendo.`;
  }
  if (state.authorizationLost) {
    return `O ${name} não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.`;
  }
  if (state.fileGone) {
    return `O arquivo não existe mais no ${name} ou o acesso a ele foi removido. Escolha o arquivo de novo.`;
  }
  if (state.httpStatus === 403) {
    return `O ${name} negou o acesso a este arquivo. Reconecte a conta aceitando todas as permissões ou escolha o arquivo pelo seletor.`;
  }
  if (state.httpStatus === 429) {
    return `O ${name} limitou temporariamente as chamadas. Aguarde alguns minutos e tente de novo.`;
  }
  if (state.httpStatus !== null && state.httpStatus >= 500) {
    return `O ${name} está instável no momento. Tente de novo em alguns minutos.`;
  }
  return `O ${name} devolveu um erro inesperado. Tente de novo; se persistir, reconecte a conta.`;
}

/** O arquivo baixado passou do teto (o tamanho informado pelo provedor pode faltar, MIDIA-257). */
export class CloudDownloadTooLargeError extends Error {
  readonly receivedBytes: number;

  constructor(receivedBytes: number) {
    super('O arquivo baixado passou do limite de tamanho.');
    this.name = 'CloudDownloadTooLargeError';
    this.receivedBytes = receivedBytes;
  }
}
