import 'server-only';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { Logger } from '@/server/lib/logger';
import { scrubSecrets } from '@/server/lib/secret-mask';
import { CloudProvider } from '@/shared/enums/cloud-provider';
import { GOOGLE_FOLDER_MIME, scopesFromText } from '@/shared/rules/cloud';
import { cleanSingleLineText } from '@/shared/rules/text';
import { CloudApiError, CloudDownloadTooLargeError } from './errors';
import type { CloudDownload, CloudFile, CloudProfile, CloudStorage, CloudTokens } from './types';

/**
 * Clientes HTTP do Google Drive e do OneDrive (`AbstractCloudClient`, `GoogleDriveClient`,
 * `OneDriveClient`; MIDIA-222 a MIDIA-241). O que é comum: `Accept: application/json`,
 * `User-Agent: Recjota/1.0 (+APP_URL)`, `cache: 'no-store'`, prazo por chamada (8 s, que cobre
 * também a conexão — como no cliente do Instagram, seção 24) e orçamento total opcional para a
 * requisição do usuário (`withTimeBudget`); as chamadas de API não seguem redirecionamento (um
 * 3xx levaria o token a outro host). Todo erro vira `CloudApiError` com os segredos
 * mascarados (token, refresh token, `client_secret`, `code`), e o log registra o erro já
 * mascarado ("{provedor}: falha de rede" / "{provedor}: erro da API", MIDIA-220).
 *
 * Download: em stream direto para o arquivo, com prazo próprio (40 s) e teto de bytes; o
 * OneDrive responde 302 para uma URL pré-assinada, que é seguida **sem** o `Authorization`
 * (só https, ou a origem do servidor falso do e2e).
 */

const MIN_BUDGET_MS = 500;
const MAX_REDIRECTS = 3;

type Secrets = ReadonlyArray<string | null | undefined>;

export interface CloudClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: readonly string[];
  timeoutMs: number;
  downloadTimeoutMs: number;
  appUrl: string;
  logger: Logger;
  now: () => Date;
  /** Origem `http://127.0.0.1:…` do servidor falso, aceita como destino de redirecionamento do download. */
  insecureRedirectOrigin: string | null;
}

export interface GoogleDriveConfig extends CloudClientConfig {
  apiKey: string;
  /** `https://accounts.google.com/o/oauth2/v2/auth` (aberta pelo navegador). */
  authUrl: string;
  tokenUrl: string;
  apiUrl: string;
}

export interface OneDriveConfig extends CloudClientConfig {
  tenant: string;
  /** Origem da tela de autorização (aberta pelo navegador): nunca trocada. */
  authorizeOrigin: string;
  /** Origem das chamadas de token (servidor). */
  loginUrl: string;
  graphUrl: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : null;
}

/**
 * Texto de terceiros que vai para o Postgres ou para a tela (perfil da conta em
 * `cloud_connections` e na auditoria; nome do arquivo no seletor e nas mensagens): sem NUL, sem
 * os demais controles e sem os de direção, como o perfil do Instagram (ARQUITETURA §24 e §26).
 * O Postgres recusa o NUL (o callback responderia 500), e um controle de direção num nome que a
 * pessoa escolhe inverte o resto na tela. O que só tinha esses caracteres vira nulo (o rótulo
 * cai no seguinte: e-mail, nome, provedor).
 */
function cleanTextOrNull(value: unknown): string | null {
  const text = textOrNull(value);
  if (text === null) {
    return null;
  }
  const clean = cleanSingleLineText(text);
  return clean === '' && text !== '' ? null : clean;
}

function intOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return Number.parseInt(value, 10);
  }
  return null;
}

function dateOrNull(value: unknown): Date | null {
  if (typeof value !== 'string') {
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function networkDetail(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const cause = (error as { cause?: unknown }).cause;
  return cause instanceof Error && cause.message !== ''
    ? `${error.message}: ${cause.message}`
    : error.message;
}

abstract class BaseCloudClient<C extends CloudClientConfig> implements CloudStorage {
  abstract readonly provider: CloudProvider;
  protected readonly config: C;
  /** Instante (`Date.now`) em que o orçamento acaba, ou `null`. */
  protected readonly deadline: number | null;

  constructor(config: C, deadline: number | null = null) {
    this.config = config;
    this.deadline = deadline;
  }

  isConfigured(): boolean {
    return (
      this.config.clientId !== '' &&
      this.config.clientSecret !== '' &&
      this.config.redirectUri !== ''
    );
  }

  scopes(): readonly string[] {
    return this.config.scopes;
  }

  abstract authorizationUrl(state: string): string;
  abstract withDeadline(at: number): CloudStorage;

  withTimeBudget(ms: number): CloudStorage {
    return this.withDeadline(Date.now() + Math.max(0, ms));
  }
  abstract exchangeCode(code: string): Promise<CloudTokens>;
  abstract refresh(refreshToken: string): Promise<CloudTokens>;
  abstract profile(accessToken: string): Promise<CloudProfile>;
  abstract listChildren(accessToken: string, folderId: string | null): Promise<CloudFile[]>;
  abstract file(accessToken: string, fileId: string): Promise<CloudFile>;
  abstract download(
    accessToken: string,
    fileId: string,
    destination: string,
    options: { maxBytes: number },
  ): Promise<CloudDownload>;

  private label(): string {
    return CloudProvider.label(this.provider);
  }

  /** Prazo desta chamada; com o orçamento no fim, falha de rede sem nem chamar. */
  private callTimeout(base: number, secrets: Secrets): number {
    if (this.deadline === null) {
      return base;
    }
    const remaining = this.deadline - Date.now();
    if (remaining < MIN_BUDGET_MS) {
      this.config.logger.warn(`${this.label()}: orçamento de tempo esgotado antes da chamada`);
      throw CloudApiError.budgetExhausted(this.provider, secrets);
    }
    return Math.min(base, Math.ceil(remaining));
  }

  private networkError(error: unknown, secrets: Secrets): CloudApiError {
    if (error instanceof CloudApiError) {
      return error;
    }
    const timedOut =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    const kind = timedOut ? 'TempoLimiteEsgotado' : 'FalhaDeConexao';
    const detail = timedOut
      ? `o ${this.label()} não respondeu dentro do prazo`
      : networkDetail(error);
    this.config.logger.warn(
      { erro: scrubSecrets(detail, secrets) },
      `${this.label()}: falha de rede`,
    );
    return CloudApiError.network(this.provider, kind, detail, secrets);
  }

  private apiError(
    status: number,
    text: string,
    secrets: Secrets,
    options: { presigned?: boolean } = {},
  ): CloudApiError {
    let body: unknown = null;
    try {
      body = text === '' ? null : JSON.parse(text);
    } catch {
      body = null;
    }
    const parsed = CloudApiError.fromResponse(this.provider, status, body, secrets);
    // 401/403 do salto sem o nosso Authorization (URL pré-assinada): nada a ver com o token da
    // conexão — não pode marcá-la como expirada nem mandar o aviso de reconectar (M20).
    const error =
      options.presigned === true && (status === 401 || status === 403)
        ? new CloudApiError(
            parsed.message,
            this.provider,
            { httpStatus: status, apiCode: parsed.apiCode, presignedRejected: true },
            secrets,
          )
        : parsed;
    this.config.logger.warn(
      {
        http: status,
        codigo: error.apiCode,
        permanente: error.isPermanent(),
        mensagem: error.message,
      },
      `${this.label()}: erro da API`,
    );
    return error;
  }

  private headers(accessToken: string | null, form: boolean): Record<string, string> {
    return {
      Accept: 'application/json',
      'User-Agent': `Recjota/1.0 (+${this.config.appUrl})`,
      ...(accessToken === null ? {} : { Authorization: `Bearer ${accessToken}` }),
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    };
  }

  /** Chamada de API que devolve JSON (`sendJson`). */
  protected async sendJson(
    url: string,
    secrets: Secrets,
    init: { accessToken?: string; form?: URLSearchParams } = {},
  ): Promise<Record<string, unknown>> {
    let response: Response;
    let text: string;
    try {
      const timeout = this.callTimeout(this.config.timeoutMs, secrets);
      response = await fetch(url, {
        method: init.form === undefined ? 'GET' : 'POST',
        headers: this.headers(init.accessToken ?? null, init.form !== undefined),
        body: init.form?.toString(),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeout),
      });
      text = await response.text();
    } catch (error) {
      throw this.networkError(error, secrets);
    }
    if (!response.ok) {
      throw this.apiError(response.status, text, secrets);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    if (!isPlainObject(json)) {
      throw CloudApiError.malformed(
        this.provider,
        `corpo não é JSON (${scrubSecrets(Array.from(text).slice(0, 120).join(''), secrets)})`,
        secrets,
      );
    }
    return json;
  }

  protected requireString(payload: Record<string, unknown>, key: string, secrets: Secrets): string {
    const value = payload[key];
    if (typeof value !== 'string' || value === '') {
      throw CloudApiError.malformed(this.provider, `campo "${key}" ausente`, secrets);
    }
    return value;
  }

  /** Id da conta no provedor (`account_id`), limpo como o resto do perfil (`cleanTextOrNull`). */
  protected requireProfileId(
    payload: Record<string, unknown>,
    key: string,
    secrets: Secrets,
  ): string {
    const id = cleanTextOrNull(this.requireString(payload, key, secrets));
    if (id === null) {
      throw CloudApiError.malformed(this.provider, `campo "${key}" ausente`, secrets);
    }
    return id;
  }

  /** `tokensFrom` (MIDIA-073): `access_token` obrigatório; `expires_in` ausente → 3600 s. */
  protected tokensFrom(payload: Record<string, unknown>, secrets: Secrets): CloudTokens {
    const accessToken = this.requireString(payload, 'access_token', secrets);
    const expiresIn = intOrNull(payload.expires_in) ?? 3600;
    return {
      accessToken,
      expiresAt: new Date(this.config.now().getTime() + expiresIn * 1000),
      refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : null,
      scopes: scopesFromText(payload.scope),
    };
  }

  private redirectAllowed(target: URL): boolean {
    if (target.protocol === 'https:') {
      return true;
    }
    return (
      this.config.insecureRedirectOrigin !== null &&
      target.origin === new URL(this.config.insecureRedirectOrigin).origin
    );
  }

  /** Download em stream com prazo, teto e SHA-256; segue até 3 redirecionamentos sem o token. */
  protected async downloadTo(
    url: string,
    accessToken: string,
    destination: string,
    maxBytes: number,
  ): Promise<CloudDownload> {
    const secrets = [accessToken];
    const signal = AbortSignal.timeout(this.config.downloadTimeoutMs);
    let response: Response;
    let hops = 0;
    try {
      let current = new URL(url);
      let auth: string | null = accessToken;
      for (;;) {
        response = await fetch(current, {
          headers: this.headers(auth, false),
          redirect: 'manual',
          cache: 'no-store',
          signal,
        });
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location !== null) {
          await response.body?.cancel();
          const next = new URL(location, current);
          if (hops >= MAX_REDIRECTS || !this.redirectAllowed(next)) {
            throw CloudApiError.malformed(
              this.provider,
              'redirecionamento recusado no download',
              secrets,
            );
          }
          // O Authorization não vai para a URL pré-assinada (outro host).
          auth = null;
          current = next;
          hops += 1;
          continue;
        }
        break;
      }
    } catch (error) {
      throw this.networkError(error, secrets);
    }
    if (!response.ok || response.body === null) {
      const text = await response.text().catch(() => '');
      throw this.apiError(response.status, text, secrets, { presigned: hops > 0 });
    }
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > maxBytes) {
          callback(new CloudDownloadTooLargeError(size));
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>),
        meter,
        createWriteStream(destination, { mode: 0o640 }),
      );
    } catch (error) {
      await rm(destination, { force: true });
      if (error instanceof CloudDownloadTooLargeError) {
        throw error;
      }
      throw this.networkError(error, secrets);
    }
    return { size, sha256: hash.digest('hex') };
  }
}

/**
 * Google Drive com escopo `drive.file` (MIDIA-222 a MIDIA-228): o app só enxerga o que a
 * pessoa escolheu no Picker; `listChildren` mostra "o que já foi escolhido".
 */
export class GoogleDriveClient extends BaseCloudClient<GoogleDriveConfig> {
  readonly provider = CloudProvider.GoogleDrive;
  static readonly FILE_FIELDS = 'id,name,mimeType,size,modifiedTime,thumbnailLink';

  withDeadline(at: number): GoogleDriveClient {
    return new GoogleDriveClient(this.config, at);
  }

  apiKey(): string {
    return this.config.apiKey;
  }

  authorizationUrl(state: string): string {
    const query = new URLSearchParams([
      ['client_id', this.config.clientId],
      ['redirect_uri', this.config.redirectUri],
      ['response_type', 'code'],
      ['scope', this.config.scopes.join(' ')],
      ['state', state],
      // offline + consent: só assim a Google devolve o refresh token (MIDIA-223).
      ['access_type', 'offline'],
      ['prompt', 'consent'],
      ['include_granted_scopes', 'true'],
    ]);
    return `${this.config.authUrl}?${query.toString()}`;
  }

  async exchangeCode(code: string): Promise<CloudTokens> {
    const secrets = [this.config.clientSecret, code];
    const payload = await this.sendJson(this.config.tokenUrl, secrets, {
      form: new URLSearchParams({
        code,
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        redirect_uri: this.config.redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    return this.tokensFrom(payload, secrets);
  }

  async refresh(refreshToken: string): Promise<CloudTokens> {
    const secrets = [this.config.clientSecret, refreshToken];
    const payload = await this.sendJson(this.config.tokenUrl, secrets, {
      form: new URLSearchParams({
        refresh_token: refreshToken,
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        grant_type: 'refresh_token',
      }),
    });
    return this.tokensFrom(payload, secrets);
  }

  async profile(accessToken: string): Promise<CloudProfile> {
    const payload = await this.sendJson(`${this.config.apiUrl}/oauth2/v3/userinfo`, [accessToken], {
      accessToken,
    });
    return {
      id: this.requireProfileId(payload, 'sub', [accessToken]),
      email: cleanTextOrNull(payload.email),
      name: cleanTextOrNull(payload.name),
    };
  }

  async listChildren(accessToken: string, folderId: string | null): Promise<CloudFile[]> {
    const parent = folderId ?? 'root';
    const query = new URLSearchParams({
      q: `'${parent.replaceAll("'", "\\'")}' in parents and trashed = false`,
      fields: `files(${GoogleDriveClient.FILE_FIELDS})`,
      pageSize: '100',
      orderBy: 'folder,name',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    const payload = await this.sendJson(
      `${this.config.apiUrl}/drive/v3/files?${query}`,
      [accessToken],
      { accessToken },
    );
    const files = Array.isArray(payload.files) ? payload.files : [];
    return files.filter(isPlainObject).map((item) => this.fileFrom(item));
  }

  async file(accessToken: string, fileId: string): Promise<CloudFile> {
    const query = new URLSearchParams({
      fields: GoogleDriveClient.FILE_FIELDS,
      supportsAllDrives: 'true',
    });
    const payload = await this.sendJson(
      `${this.config.apiUrl}/drive/v3/files/${encodeURIComponent(fileId)}?${query}`,
      [accessToken],
      { accessToken },
    );
    return this.fileFrom(payload);
  }

  async download(
    accessToken: string,
    fileId: string,
    destination: string,
    options: { maxBytes: number },
  ): Promise<CloudDownload> {
    const query = new URLSearchParams({ alt: 'media', supportsAllDrives: 'true' });
    return this.downloadTo(
      `${this.config.apiUrl}/drive/v3/files/${encodeURIComponent(fileId)}?${query}`,
      accessToken,
      destination,
      options.maxBytes,
    );
  }

  private fileFrom(item: Record<string, unknown>): CloudFile {
    const mime = textOrNull(item.mimeType);
    return {
      id: textOrNull(item.id) ?? '',
      name: cleanTextOrNull(item.name) ?? 'sem nome',
      mimeType: mime,
      sizeBytes: intOrNull(item.size),
      isFolder: mime === GOOGLE_FOLDER_MIME,
      modifiedAt: dateOrNull(item.modifiedTime),
      thumbnailUrl: textOrNull(item.thumbnailLink),
    };
  }
}

/**
 * OneDrive pessoal e corporativo pelo Microsoft Graph (`/me/drive`), com OAuth no Entra ID
 * (tenant `common`, MIDIA-230 a MIDIA-236).
 */
export class OneDriveClient extends BaseCloudClient<OneDriveConfig> {
  readonly provider = CloudProvider.OneDrive;
  static readonly ITEM_SELECT = 'id,name,size,file,folder,lastModifiedDateTime';

  withDeadline(at: number): OneDriveClient {
    return new OneDriveClient(this.config, at);
  }

  authorizationUrl(state: string): string {
    const query = new URLSearchParams([
      ['client_id', this.config.clientId],
      ['response_type', 'code'],
      ['redirect_uri', this.config.redirectUri],
      ['response_mode', 'query'],
      ['scope', this.config.scopes.join(' ')],
      ['state', state],
      ['prompt', 'select_account'],
    ]);
    return `${this.config.authorizeOrigin}/${encodeURIComponent(this.config.tenant)}/oauth2/v2.0/authorize?${query}`;
  }

  private tokenEndpoint(): string {
    return `${this.config.loginUrl}/${encodeURIComponent(this.config.tenant)}/oauth2/v2.0/token`;
  }

  async exchangeCode(code: string): Promise<CloudTokens> {
    const secrets = [this.config.clientSecret, code];
    const payload = await this.sendJson(this.tokenEndpoint(), secrets, {
      form: new URLSearchParams({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        code,
        redirect_uri: this.config.redirectUri,
        grant_type: 'authorization_code',
        scope: this.config.scopes.join(' '),
      }),
    });
    return this.tokensFrom(payload, secrets);
  }

  async refresh(refreshToken: string): Promise<CloudTokens> {
    const secrets = [this.config.clientSecret, refreshToken];
    const payload = await this.sendJson(this.tokenEndpoint(), secrets, {
      form: new URLSearchParams({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
        scope: this.config.scopes.join(' '),
      }),
    });
    return this.tokensFrom(payload, secrets);
  }

  async profile(accessToken: string): Promise<CloudProfile> {
    const query = new URLSearchParams({ $select: 'id,displayName,mail,userPrincipalName' });
    const payload = await this.sendJson(`${this.config.graphUrl}/me?${query}`, [accessToken], {
      accessToken,
    });
    return {
      id: this.requireProfileId(payload, 'id', [accessToken]),
      email: cleanTextOrNull(payload.mail) ?? cleanTextOrNull(payload.userPrincipalName),
      name: cleanTextOrNull(payload.displayName),
    };
  }

  async listChildren(accessToken: string, folderId: string | null): Promise<CloudFile[]> {
    const path =
      folderId === null
        ? '/me/drive/root/children'
        : `/me/drive/items/${encodeURIComponent(folderId)}/children`;
    const query = new URLSearchParams({
      $select: OneDriveClient.ITEM_SELECT,
      $top: '200',
      $orderby: 'name',
    });
    const payload = await this.sendJson(`${this.config.graphUrl}${path}?${query}`, [accessToken], {
      accessToken,
    });
    const items = Array.isArray(payload.value) ? payload.value : [];
    return items.filter(isPlainObject).map((item) => this.fileFrom(item));
  }

  async file(accessToken: string, fileId: string): Promise<CloudFile> {
    const query = new URLSearchParams({ $select: OneDriveClient.ITEM_SELECT });
    const payload = await this.sendJson(
      `${this.config.graphUrl}/me/drive/items/${encodeURIComponent(fileId)}?${query}`,
      [accessToken],
      { accessToken },
    );
    return this.fileFrom(payload);
  }

  async download(
    accessToken: string,
    fileId: string,
    destination: string,
    options: { maxBytes: number },
  ): Promise<CloudDownload> {
    return this.downloadTo(
      `${this.config.graphUrl}/me/drive/items/${encodeURIComponent(fileId)}/content`,
      accessToken,
      destination,
      options.maxBytes,
    );
  }

  private fileFrom(item: Record<string, unknown>): CloudFile {
    const file = isPlainObject(item.file) ? item.file : null;
    return {
      id: textOrNull(item.id) ?? '',
      name: cleanTextOrNull(item.name) ?? 'sem nome',
      mimeType: file === null ? null : textOrNull(file.mimeType),
      sizeBytes: intOrNull(item.size),
      isFolder: item.folder !== undefined && item.folder !== null,
      modifiedAt: dateOrNull(item.lastModifiedDateTime),
      thumbnailUrl: null,
    };
  }
}
