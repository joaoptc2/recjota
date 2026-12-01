// Fora do Next (worker, scripts de CLI via tsx), o pacote 'server-only' lança
// erro ao ser importado, porque só o Next resolve a condição "react-server".
// Este hook faz 'server-only' virar um módulo vazio nesses processos.
// Uso: tsx --import ./scripts/server-only-hook.mjs arquivo.ts
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') {
      return { url: 'data:text/javascript,export{}', format: 'module', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
