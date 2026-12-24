import 'server-only';
import type { RequestContext } from '@/server/authz/context';

/**
 * Leitura feita uma vez por requisição, para a página e o `generateMetadata`
 * dela (que o Next chama separados e, sem isto, repetiam a consulta inteira:
 * post, cliente, conta, pedido, mídias, conversa…). A chave é o contexto da
 * requisição — o mesmo objeto nos dois, porque `requireAgencyContext` e
 * `requireClientContext` são `cache()` do React, que o Next compartilha entre
 * `generateMetadata` e a página — mais o argumento da leitura (o ULID, ou a
 * query string da página com `?cliente=`). Nada muda na autorização: a
 * primeira chamada roda a leitura inteira, com a policy, e a segunda recebe a
 * mesma promessa (o mesmo resultado ou o mesmo erro, 403/404). O contexto de
 * outra requisição é outro objeto e não enxerga nada daqui (`WeakMap`: some
 * com o contexto). Só para leituras de página: uma Server Action que muda e
 * relê no mesmo contexto leria o valor antigo.
 */
function memoizeByKey<A, R>(
  load: (ctx: RequestContext, arg: A) => Promise<R>,
  keyOf: (arg: A) => string,
): (ctx: RequestContext, arg: A) => Promise<R> {
  const byContext = new WeakMap<RequestContext, Map<string, Promise<R>>>();
  return (ctx, arg) => {
    let entries = byContext.get(ctx);
    if (entries === undefined) {
      entries = new Map();
      byContext.set(ctx, entries);
    }
    const key = keyOf(arg);
    let pending = entries.get(key);
    if (pending === undefined) {
      pending = load(ctx, arg);
      entries.set(key, pending);
    }
    return pending;
  };
}

/** Leitura de página por ULID (`/painel/posts/<ulid>`, `/painel/clientes/<ulid>`…). */
export function memoizePerRequest<R>(
  load: (ctx: RequestContext, ulid: string) => Promise<R>,
): (ctx: RequestContext, ulid: string) => Promise<R> {
  return memoizeByKey(load, (ulid) => ulid);
}

/** Query string de uma página (`searchParams` resolvido). */
export type PageQuery = Readonly<Record<string, string | string[] | undefined>>;

/**
 * Chave estável da query string: a mesma para a página e o `generateMetadata`
 * (que recebem objetos diferentes com o mesmo conteúdo), sem depender da
 * ordem das chaves e sem as ausentes.
 */
export function pageQueryKey(query: PageQuery): string {
  const entries = Object.entries(query)
    .filter((entry): entry is [string, string | string[]] => entry[1] !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(entries);
}

/**
 * Leitura de página que depende da query string (`?cliente=`, filtros,
 * período): a mesma query na mesma requisição recebe a mesma promessa.
 */
export function memoizePerRequestByQuery<R>(
  load: (ctx: RequestContext, query: PageQuery) => Promise<R>,
): (ctx: RequestContext, query: PageQuery) => Promise<R> {
  return memoizeByKey(load, pageQueryKey);
}

/** Leitura de página sem argumento (só o contexto da requisição). */
export function memoizeOncePerRequest<R>(
  load: (ctx: RequestContext) => Promise<R>,
): (ctx: RequestContext) => Promise<R> {
  const memo = memoizeByKey<null, R>(
    (ctx) => load(ctx),
    () => '',
  );
  return (ctx) => memo(ctx, null);
}
