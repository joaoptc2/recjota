import 'server-only';
import { forbidden, notFound } from 'next/navigation';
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
