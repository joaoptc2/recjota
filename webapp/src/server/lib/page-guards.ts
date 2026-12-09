import 'server-only';
import type { Metadata } from 'next';
import { forbidden, notFound } from 'next/navigation';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { ForbiddenError, NotFoundError } from './errors';

/**
 * Como um erro de domínio vira página de erro (docs/ARQUITETURA.md, seção 15):
 *
 * - `ForbiddenError` (policy negou, `assertCan`) → `forbidden()` do Next 16
 *   (`experimental.authInterrupts` no next.config.ts): status 403 e a página
 *   `src/app/forbidden.tsx` em pt-BR;
 * - `NotFoundError` → `notFound()`: status 404 e `src/app/not-found.tsx`;
 * - o resto sobe para `error.tsx` (500).
 *
 * Uso em page/layout: `const post = await withPageErrors(() => getPost(ctx, ulid));`
 * ou, numa checagem direta, `if (!can(ctx, policy, 'viewAny')) forbidden();`.
 * Server Actions não usam isto: devolvem `ActionResult` (`actionFailure`).
 */
export async function withPageErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throwAsHttpInterrupt(error);
  }
}

/** Converte `ForbiddenError`/`NotFoundError` na interrupção do Next; relança o resto. */
export function throwAsHttpInterrupt(error: unknown): never {
  if (error instanceof ForbiddenError) {
    forbidden();
  }
  if (error instanceof NotFoundError) {
    notFound();
  }
  throw error;
}

/**
 * `generateMetadata` de página que pode negar acesso: devolve o título da
 * leitura e, na negativa da policy, o título da página de acesso negado
 * ("Você não tem acesso a isto"). Chamar `forbidden()` aqui faz o Next
 * resolver os metadados pela convenção do not-found, e o 403 saía com o
 * título "Página não encontrada" (a página em si continua chamando
 * `withPageErrors`, que manda o 403 com a tela certa). O 404 continua saindo
 * daqui pelo `notFound()`: só assim o Next usa o `metadata` do `not-found.tsx`
 * mais próximo.
 */
export async function titleOrHttpInterrupt<T>(
  work: () => Promise<T>,
  title: (data: T) => string,
): Promise<Metadata> {
  let data: T;
  try {
    data = await work();
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return { title: ERROR_CONTENT[403].title };
    }
    throwAsHttpInterrupt(error);
  }
  return { title: title(data) };
}
