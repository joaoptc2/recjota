import 'server-only';
import type { Logger } from '@/server/lib/logger';
import { scrubSecrets } from '@/server/lib/secret-mask';
import { AccountType } from '@/shared/enums/account-type';
import { cleanSingleLineText } from '@/shared/rules/text';
import {
  BUDGET_EXHAUSTED_NAME,
  BudgetExhaustedError,
  CONNECTION_FAILURE_NAME,
  InstagramApiError,
  TIMEOUT_FAILURE_NAME,
} from './errors';
import type { GraphParams, InstagramApi, InstagramProfile, InstagramTokens } from './types';

/**
 * Cliente HTTP da Instagram API with Instagram Login (`InstagramClient.php`, INSTAGRAM-200 a
 * INSTAGRAM-209, INSTAGRAM-359, INSTAGRAM-361).
 *
 * - OAuth: URL de autorização, troca do code, token longo e renovação.
 * - `get`/`post` genéricos na Graph API (o motor de publicação do passo C2 usa estes).
 * - Cabeçalhos de uso (`X-App-Usage`, `X-Business-Use-Case-Usage`) no log, com aviso quando
 *   algum bucket passa de 80%.
 * - Todo erro HTTP, de rede ou de formato vira `InstagramApiError`, com segredos mascarados.
 *
 * Toda chamada tem prazo (`timeoutMs`, 8 s por padrão, que cobre também a conexão: o `fetch`
 * do Node não separa o prazo de conexão sem um `dispatcher` do undici, que não é dependência
 * de execução) e não segue redirecionamento (um 3xx levaria o token para outro host). O
 * callback OAuth roda dentro da requisição do usuário com `withTimeBudget(8 s)` repartido
 * entre as três chamadas. O `fetch` é o global, que os testes interceptam com o `MockAgent`.
 */

export const USAGE_WARNING_THRESHOLD = 80;
const USAGE_HEADERS = ['X-App-Usage', 'X-Business-Use-Case-Usage'] as const;
const PERCENT_KEYS = new Set(['call_count', 'total_time', 'total_cputime']);
/** Abaixo disso de orçamento a chamada nem sai (INSTAGRAM-201). */
const MIN_BUDGET_MS = 500;

export interface InstagramClientConfig {
  appId: string;
  appSecret: string;
  redirectUri: string;
  apiVersion: string;
  webhookVerifyToken: string;
  scopes: readonly string[];
  /** Prazo de cada chamada em ms (padrão 8 000). */
  timeoutMs: number;
  tokenTtlDays: number;
  /** `https://graph.instagram.com` (ou o servidor falso dos testes). */
  graphOrigin: string;
  /** `https://api.instagram.com` (troca do code). */
  oauthOrigin: string;
  /** `https://www.instagram.com/oauth/authorize` (aberta pelo navegador). */
  authorizeUrl: string;
  appUrl: string;
  logger: Logger;
  /** Relógio das validades (os testes injetam). */
  now: () => Date;
}

type Secrets = ReadonlyArray<string | null | undefined>;

/** `JSON.parse` que preserva como texto os inteiros acima de 2^53 (ids da Meta, INSTAGRAM-359). */
export function parseMetaJson(text: string): unknown {
  return JSON.parse(text, ((_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' && !Number.isSafeInteger(value) && Number.isInteger(value)
      ? (context?.source ?? String(value))
      : value) as (key: string, value: unknown) => unknown);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function formValue(value: string | number | boolean): string {
  // Como o http_build_query do PHP (o asForm() do Laravel): verdadeiro "1", falso "0".
  if (typeof value === 'boolean') {
    return value ? '1' : '0';
  }
  return String(value);
}

function toSearchParams(params: GraphParams): URLSearchParams {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined) {
      search.append(key, formValue(value));
    }
  }
  return search;
}

/** Buckets de uso acima do limite, com o caminho em pontos (`<id>.0.call_count`, INSTAGRAM-361). */
export function usageBucketsAbove(
  usage: unknown,
  threshold = USAGE_WARNING_THRESHOLD,
  prefix = '',
): Record<string, number> {
  const above: Record<string, number> = {};
  if (usage === null || typeof usage !== 'object') {
    return above;
  }
  for (const [key, value] of Object.entries(usage as Record<string, unknown>)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (value !== null && typeof value === 'object') {
      Object.assign(above, usageBucketsAbove(value, threshold, path));
      continue;
    }
    const numeric =
      typeof value === 'number'
        ? value
        : typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))
          ? Number(value)
          : null;
    if (numeric !== null && PERCENT_KEYS.has(key) && numeric > threshold) {
      above[path] = numeric;
    }
  }
  return above;
}

/** `account_type` contendo "creator" (ex.: MEDIA_CREATOR) → Creator; o resto → Business. */
export function profileFromApi(payload: Record<string, unknown>): InstagramProfile {
  // Texto de terceiros vai para `social_accounts` (@, nome, tipo, foto, ids): sem NUL, sem os
  // demais controles e sem os de direção — o Postgres recusa o NUL e o callback responderia
  // 500 (o mesmo cuidado do webhook, ARQUITETURA §24).
  const text = (value: unknown): string | null =>
    typeof value === 'string'
      ? cleanSingleLineText(value)
      : typeof value === 'number'
        ? String(value)
        : null;
  const id = text(payload.id) ?? '';
  const type = (text(payload.account_type) ?? 'business').toLowerCase();
  return {
    id,
    igUserId: text(payload.user_id) ?? id,
    username: text(payload.username),
    name: text(payload.name),
    accountType: type.includes('creator') ? AccountType.Creator : AccountType.Business,
    profilePictureUrl: text(payload.profile_picture_url),
  };
}

export class InstagramClient implements InstagramApi {
  private readonly config: InstagramClientConfig;
  /** Instante (Date.now) em que o orçamento acaba, ou `null` sem orçamento. */
  private readonly deadline: number | null;

  constructor(config: InstagramClientConfig, deadline: number | null = null) {
    this.config = config;
    this.deadline = deadline;
  }

  isConfigured(): boolean {
    return (
      this.config.appId !== '' && this.config.appSecret !== '' && this.config.redirectUri !== ''
    );
  }

  scopes(): readonly string[] {
    return this.config.scopes;
  }

  withTimeBudget(ms: number): InstagramClient {
    return new InstagramClient(this.config, Date.now() + Math.max(0, ms));
  }

  defaultExpiry(): Date {
    return new Date(this.config.now().getTime() + this.config.tokenTtlDays * 86_400_000);
  }

  authorizationUrl(state: string): string {
    // Mesma ordem e codificação do http_build_query (vírgulas do scope como %2C).
    const query = new URLSearchParams([
      ['client_id', this.config.appId],
      ['redirect_uri', this.config.redirectUri],
      ['scope', this.config.scopes.join(',')],
      ['response_type', 'code'],
      ['state', state],
    ]);
    return `${this.config.authorizeUrl}?${query.toString()}`;
  }

  async exchangeCode(code: string): Promise<InstagramTokens> {
    const secrets = [this.config.appSecret, code];
    const body = toSearchParams({
      client_id: this.config.appId,
      client_secret: this.config.appSecret,
      grant_type: 'authorization_code',
      redirect_uri: this.config.redirectUri,
      code,
    });
    let response = await this.send(`${this.config.oauthOrigin}/oauth/access_token`, secrets, {
      method: 'POST',
      body,
    });
    // A API with Instagram Login devolve {"data":[{...}]}; versões antigas, o objeto direto.
    const data = response.data;
    if (Array.isArray(data) && isPlainObject(data[0])) {
      response = data[0];
    }
    const accessToken = this.requireString(response, 'access_token', secrets);
    const userId = response.user_id;
    return {
      accessToken,
      // Token curto vale cerca de 1 h; a API não informa expires_in aqui.
      expiresAt: new Date(this.config.now().getTime() + 3_600_000),
      userId: typeof userId === 'string' || typeof userId === 'number' ? String(userId) : null,
      permissions: permissionsFrom(response.permissions),
    };
  }

  async exchangeForLongLived(shortLivedToken: string): Promise<InstagramTokens> {
    const secrets = [this.config.appSecret, shortLivedToken];
    const query = toSearchParams({
      grant_type: 'ig_exchange_token',
      client_secret: this.config.appSecret,
      access_token: shortLivedToken,
    });
    const response = await this.send(`${this.graphUrl('/access_token')}?${query}`, secrets);
    return this.longLivedTokensFrom(response, secrets);
  }

  async refreshLongLived(longLivedToken: string): Promise<InstagramTokens> {
    const secrets = [this.config.appSecret, longLivedToken];
    const query = toSearchParams({
      grant_type: 'ig_refresh_token',
      access_token: longLivedToken,
    });
    const response = await this.send(`${this.graphUrl('/refresh_access_token')}?${query}`, secrets);
    return this.longLivedTokensFrom(response, secrets);
  }

  async me(accessToken: string): Promise<InstagramProfile> {
    const payload = await this.get('/me', accessToken, {
      fields: 'id,user_id,username,name,account_type,profile_picture_url',
    });
    const profile = profileFromApi(payload);
    if (profile.id === '') {
      throw InstagramApiError.malformed('/me sem id', [accessToken, this.config.appSecret]);
    }
    return profile;
  }

  async get(
    path: string,
    accessToken: string,
    query: GraphParams = {},
  ): Promise<Record<string, unknown>> {
    const search = toSearchParams({ ...query, access_token: accessToken });
    return this.send(`${this.graphUrl(path)}?${search}`, [this.config.appSecret, accessToken]);
  }

  async post(
    path: string,
    accessToken: string,
    params: GraphParams = {},
  ): Promise<Record<string, unknown>> {
    return this.send(this.graphUrl(path), [this.config.appSecret, accessToken], {
      method: 'POST',
      body: toSearchParams({ ...params, access_token: accessToken }),
    });
  }

  graphUrl(path: string): string {
    return `${this.config.graphOrigin.replace(/\/+$/, '')}/${this.config.apiVersion}/${path.replace(/^\/+/, '')}`;
  }

  // ------------------------------------------------------------------ interno

  /** Prazo desta chamada; lança `BudgetExhaustedError` com o orçamento no fim. */
  private callTimeout(): number {
    if (this.deadline === null) {
      return this.config.timeoutMs;
    }
    const remaining = this.deadline - Date.now();
    if (remaining < MIN_BUDGET_MS) {
      throw new BudgetExhaustedError();
    }
    return Math.min(this.config.timeoutMs, Math.ceil(remaining));
  }

  private async send(
    url: string,
    secrets: Secrets,
    init: { method?: 'GET' | 'POST'; body?: URLSearchParams } = {},
  ): Promise<Record<string, unknown>> {
    const log = this.config.logger;
    let response: Response;
    let text: string;
    try {
      const timeout = this.callTimeout();
      response = await fetch(url, {
        method: init.method ?? 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': `Recjota/1.0 (+${this.config.appUrl})`,
          ...(init.body === undefined
            ? {}
            : { 'Content-Type': 'application/x-www-form-urlencoded' }),
        },
        body: init.body?.toString(),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeout),
      });
      text = await response.text();
    } catch (error) {
      if (error instanceof BudgetExhaustedError) {
        log.warn('Instagram: orçamento de tempo esgotado antes da chamada');
        throw InstagramApiError.network(BUDGET_EXHAUSTED_NAME, error.message, secrets);
      }
      const timedOut =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      const kind = timedOut ? TIMEOUT_FAILURE_NAME : CONNECTION_FAILURE_NAME;
      const detail = timedOut ? 'o Instagram não respondeu dentro do prazo' : networkDetail(error);
      log.warn({ erro: scrubSecrets(detail, secrets) }, 'Instagram: falha de rede');
      throw InstagramApiError.network(kind, detail, secrets);
    }

    this.recordUsage(response);

    let json: unknown = null;
    let parsed = true;
    try {
      json = text === '' ? null : parseMetaJson(text);
    } catch {
      parsed = false;
    }

    if (!response.ok) {
      const error = InstagramApiError.fromResponse(response.status, parsed ? json : null, secrets);
      log.warn(
        {
          http: response.status,
          codigo: error.apiCode,
          subcodigo: error.apiSubcode,
          tipo: error.apiType,
          trace: error.traceId,
          permanente: error.isPermanent(),
          mensagem: error.message,
        },
        'Instagram: erro da API',
      );
      throw error;
    }

    if (!parsed || !isPlainObject(json)) {
      throw InstagramApiError.malformed(
        `corpo não é JSON (${Array.from(text).slice(0, 120).join('')})`,
        secrets,
      );
    }
    return json;
  }

  private recordUsage(response: Response): void {
    for (const header of USAGE_HEADERS) {
      const raw = response.headers.get(header);
      if (raw === null || raw === '') {
        continue;
      }
      let usage: unknown;
      try {
        const decoded: unknown = JSON.parse(raw);
        usage = decoded !== null && typeof decoded === 'object' ? decoded : { raw };
      } catch {
        usage = { raw };
      }
      this.config.logger.info({ cabecalho: header, uso: usage }, 'Instagram: uso da API');
      const buckets = usageBucketsAbove(usage);
      if (Object.keys(buckets).length > 0) {
        this.config.logger.warn(
          { cabecalho: header, buckets },
          `Instagram: uso da API acima de ${USAGE_WARNING_THRESHOLD}%`,
        );
      }
    }
  }

  private longLivedTokensFrom(
    response: Record<string, unknown>,
    secrets: Secrets,
  ): InstagramTokens {
    const accessToken = this.requireString(response, 'access_token', secrets);
    const expiresIn = Number(response.expires_in);
    return {
      accessToken,
      expiresAt:
        Number.isFinite(expiresIn) && Math.trunc(expiresIn) > 0
          ? new Date(this.config.now().getTime() + Math.trunc(expiresIn) * 1000)
          : this.defaultExpiry(),
      userId: null,
      permissions: [],
    };
  }

  private requireString(response: Record<string, unknown>, key: string, secrets: Secrets): string {
    const value = response[key];
    if (typeof value !== 'string' || value === '') {
      throw InstagramApiError.malformed(`campo ${key} ausente`, secrets);
    }
    return value;
  }
}

/** `permissions` em texto separado por vírgula ou em lista, sem vazios (INSTAGRAM-203). */
export function permissionsFrom(value: unknown): string[] {
  const list = typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : [];
  // Aparadas (no Laravel não): com a conferência dos escopos obrigatórios (INSTAGRAM-382), um
  // ", " da Meta recusaria a conta que tem todas as permissões (" instagram_business_…"). E
  // limpas como o resto do texto da Meta (ARQUITETURA §24): os escopos vão para
  // `social_accounts.scopes` e para a auditoria, e um NUL faria o insert do callback falhar (500).
  return list
    .map((item) =>
      typeof item === 'string' || typeof item === 'number'
        ? cleanSingleLineText(String(item)).trim()
        : '',
    )
    .filter((item) => item !== '');
}

/** Detalhe da falha de rede (a causa do `fetch failed` do undici, sem a URL). */
function networkDetail(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message !== '') {
    return `${error.message}: ${cause.message}`;
  }
  return error.message;
}
