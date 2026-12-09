/**
 * Instrumentação do Next (`register()` roda uma vez quando o servidor sobe):
 * os erros do banco que o Next imprime no stderr (página, `generateMetadata`
 * ou Server Action que não tratou o erro) saem sem os parâmetros da consulta
 * nem o `detail` do Postgres — que podem trazer hash de token, endereço de
 * push, chave `auth` ou e-mail (`src/server/lib/db-errors.ts`; o logger faz
 * o mesmo nos logs dele). Só no runtime Node.js.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { redactDatabaseErrorsInConsole } = await import('@/server/lib/db-errors');
    redactDatabaseErrorsInConsole();
  }
}
