import 'server-only';
import type { RequestContext } from '@/server/authz/context';

/**
 * Leitura feita uma vez por requisição, para a página e o `generateMetadata`
 * dela (que o Next chama separados e, sem isto, repetiam a consulta inteira:
 * post, cliente, conta, pedido, mídias, conversa…). A chave é o contexto da
 * requisição — o mesmo objeto nos dois, porque `requireAgencyContext` e
 * `requireClientContext` são `cache()` do React, que o Next compartilha entre
 * `generateMetadata` e a página — mais o ULID. Nada muda na autorização: a
 * primeira chamada roda a leitura inteira, com a policy, e a segunda recebe a
 * mesma promessa (o mesmo resultado ou o mesmo erro, 403/404). O contexto de
 * outra requisição é outro objeto e não enxerga nada daqui (`WeakMap`: some
 * com o contexto). Só para leituras de página: uma Server Action que muda e
 * relê no mesmo contexto leria o valor antigo.
 */
export function memoizePerRequest<R>(
  load: (ctx: RequestContext, ulid: string) => Promise<R>,
): (ctx: RequestContext, ulid: string) => Promise<R> {
  const byContext = new WeakMap<RequestContext, Map<string, Promise<R>>>();
  return (ctx, ulid) => {
    let entries = byContext.get(ctx);
    if (entries === undefined) {
      entries = new Map();
      byContext.set(ctx, entries);
    }
    let pending = entries.get(ulid);
    if (pending === undefined) {
      pending = load(ctx, ulid);
      entries.set(ulid, pending);
    }
    return pending;
  };
}
