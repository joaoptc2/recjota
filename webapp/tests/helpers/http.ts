import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type Dispatcher,
  getGlobalDispatcher,
  type Interceptable,
  MockAgent,
  type MockCallHistoryLog,
  setGlobalDispatcher,
} from 'undici';

/**
 * Interceptação de fetch para testes de integrações externas.
 *
 * O `fetch` global do Node usa o dispatcher global do undici; trocamos esse
 * dispatcher por um `MockAgent` com rede desligada. Toda chamada precisa ter
 * uma resposta registrada, de preferência uma fixture real de tests/fixtures.
 *
 *   const http = mockFetch();
 *   http.on('GET', 'https://graph.instagram.com/v23.0/me', { query: { fields: 'user_id,username' } })
 *     .replyFixture('instagram/me.json');
 *   ... código sob teste ...
 *   http.assertDone();     // toda resposta registrada foi usada
 *   http.restore();        // (ou deixe o afterEach do mockFetch fazer)
 */

export const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));

function fixturePath(name: string): string {
  const resolved = path.resolve(FIXTURES_DIR, name);
  if (!resolved.startsWith(FIXTURES_DIR)) {
    throw new Error(`Fixture fora de tests/fixtures: ${name}`);
  }
  return resolved;
}

/** Conteúdo cru de uma fixture (ex.: 'instagram/me.json'). */
export function fixtureText(name: string): string {
  return readFileSync(fixturePath(name), 'utf8');
}

/** Fixture JSON já interpretada. */
export function fixture<T = unknown>(name: string): T {
  return JSON.parse(fixtureText(name)) as T;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';

export interface InterceptOptions {
  /**
   * Parâmetros de query exigidos (os demais são ignorados). Sem esta opção,
   * qualquer query string casa — útil para `access_token` na Graph API.
   */
  query?: Record<string, string>;
  /** Corpo exigido: texto exato, regex ou função. */
  body?: string | RegExp | ((body: string) => boolean);
  /** Cabeçalhos exigidos. */
  headers?: Record<string, string | RegExp>;
}

export interface ReplyOptions {
  status?: number;
  headers?: Record<string, string>;
  /** Quantas vezes esta resposta vale (padrão 1). */
  times?: number;
  /** Vale para sempre. */
  persist?: boolean;
  /** Atraso em ms. */
  delay?: number;
}

export interface PendingReply {
  /** Responde com o conteúdo de tests/fixtures/<name>. */
  replyFixture(name: string, options?: ReplyOptions): void;
  /** Responde com JSON. */
  replyJson(data: unknown, options?: ReplyOptions): void;
  /** Responde com texto/binário cru. */
  reply(body: string | Buffer, options?: ReplyOptions): void;
  /** Simula falha de rede (ex.: new Error('ECONNRESET')). */
  replyWithError(error: Error, options?: Pick<ReplyOptions, 'times' | 'persist'>): void;
}

function pathMatcher(pathname: string, query: Record<string, string> | undefined) {
  return (requestPath: string): boolean => {
    const url = new URL(requestPath, 'http://mock.local');
    if (url.pathname !== pathname) {
      return false;
    }
    if (query === undefined) {
      return true;
    }
    return Object.entries(query).every(([key, value]) => url.searchParams.get(key) === value);
  };
}

function isAsyncIterable(value: unknown): value is AsyncIterable<Uint8Array | string> {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

/**
 * MockAgent que lê o corpo em stream antes de casar a requisição. O fetch do
 * Node manda o corpo como stream; sem isto, `body` nas interceptações e o
 * histórico de chamadas não veem o conteúdo enviado.
 */
class BufferingMockAgent extends MockAgent {
  override dispatch(
    options: Dispatcher.DispatchOptions,
    handler: Dispatcher.DispatchHandler,
  ): boolean {
    const body = options.body;
    if (!isAsyncIterable(body)) {
      return super.dispatch(options, handler);
    }
    const fail = (error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      if (typeof handler.onResponseError === 'function') {
        handler.onResponseError(null as unknown as Dispatcher.DispatchController, failure);
      } else {
        (handler as { onError?: (error: Error) => void }).onError?.(failure);
      }
    };
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of body) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
      }
      return Buffer.concat(chunks).toString('utf8');
    })().then((text) => {
      try {
        super.dispatch({ ...options, body: text }, handler);
      } catch (error) {
        fail(error);
      }
    }, fail);
    return true;
  }
}

export class FetchMock {
  readonly agent: MockAgent;
  private readonly previous: Dispatcher;
  private restored = false;

  constructor() {
    this.previous = getGlobalDispatcher();
    this.agent = new BufferingMockAgent({ enableCallHistory: true });
    this.agent.disableNetConnect();
    setGlobalDispatcher(this.agent);
  }

  /**
   * Registra uma resposta para `method url`. A URL é absoluta; a query string
   * da URL, se houver, entra como `query` exigida.
   */
  on(method: HttpMethod, url: string, options: InterceptOptions = {}): PendingReply {
    const parsed = new URL(url);
    const query = { ...Object.fromEntries(parsed.searchParams), ...options.query };
    const pool: Interceptable = this.agent.get(parsed.origin);
    const interceptor = pool.intercept({
      method,
      path: pathMatcher(parsed.pathname, Object.keys(query).length > 0 ? query : undefined),
      ...(options.body !== undefined ? { body: options.body } : {}),
      ...(options.headers !== undefined ? { headers: options.headers } : {}),
    });

    const finish = (
      scope: ReturnType<typeof interceptor.reply>,
      replyOptions: Pick<ReplyOptions, 'times' | 'persist' | 'delay'>,
    ) => {
      if (replyOptions.delay !== undefined) scope.delay(replyOptions.delay);
      if (replyOptions.persist) scope.persist();
      else if (replyOptions.times !== undefined) scope.times(replyOptions.times);
    };

    const replyRaw = (body: string | Buffer, contentType: string, replyOptions: ReplyOptions) => {
      const scope = interceptor.reply(replyOptions.status ?? 200, body, {
        headers: { 'content-type': contentType, ...replyOptions.headers },
      });
      finish(scope, replyOptions);
    };

    return {
      replyFixture: (name, replyOptions = {}) => {
        const contentType = name.endsWith('.json')
          ? 'application/json'
          : 'application/octet-stream';
        replyRaw(readFileSync(fixturePath(name)), contentType, replyOptions);
      },
      replyJson: (data, replyOptions = {}) => {
        replyRaw(JSON.stringify(data), 'application/json', replyOptions);
      },
      reply: (body, replyOptions = {}) => {
        replyRaw(body, 'text/plain; charset=utf-8', replyOptions);
      },
      replyWithError: (error, replyOptions = {}) => {
        finish(interceptor.replyWithError(error), replyOptions);
      },
    };
  }

  /** Requisições feitas até agora (método, URL completa, query, corpo, cabeçalhos). */
  calls(): MockCallHistoryLog[] {
    return this.agent.getCallHistory()?.calls() ?? [];
  }

  lastCall(): MockCallHistoryLog | undefined {
    return this.calls().at(-1);
  }

  /** Falha se alguma resposta registrada (não persistente) não foi usada. */
  assertDone(): void {
    this.agent.assertNoPendingInterceptors();
  }

  /** Devolve o dispatcher anterior (a guarda de rede dos testes). */
  async restore(): Promise<void> {
    if (this.restored) return;
    this.restored = true;
    setGlobalDispatcher(this.previous);
    await this.agent.close();
  }
}

/** Instala um `FetchMock` (lembre de `await http.restore()` no afterEach). */
export function mockFetch(): FetchMock {
  return new FetchMock();
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Guarda de rede instalada em todo processo de teste: fetch para fora de
 * localhost falha com erro do undici em vez de sair para a internet.
 */
export function installNetworkGuard(): MockAgent {
  const guard = new MockAgent();
  guard.disableNetConnect();
  guard.enableNetConnect((host) => LOCAL_HOSTS.has(host.replace(/:\d+$/, '')));
  setGlobalDispatcher(guard);
  return guard;
}
