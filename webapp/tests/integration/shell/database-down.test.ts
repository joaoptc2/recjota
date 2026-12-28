import { beforeEach, describe, expect, it, vi } from 'vitest';
import HomePage from '@/app/page';
import { requireAgency } from '@/server/auth/current-user';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { closeDb } from '@/server/db/client';
import { resetEnvCache } from '@/server/lib/env';
import { getShellBranding } from '@/server/modules/shell/queries';
import { RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { fakeRequest, redirectTarget, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Banco fora do ar numa tela (TELAS-195, TELAS-402; decisão em ARQUITETURA §15): no Laravel,
 * qualquer erro de banco virava a página 503 "Sem conexão com o banco" com o roteiro do
 * hPanel. Aqui a leitura que falha lança o erro do banco, que o `error.tsx` mostra como o
 * 500 em pt-BR com o código do registro (o `digest`, que liga ao log), sem mandar ninguém
 * ao login nem apagar a sessão — quem estava logado continua logado quando o banco volta.
 * A casca segue com a marca do `.env` (o `getShellBranding` tem reserva), e o `/api/health`
 * responde 503 com o banco fora (seção 29; `tests/integration/system/health.test.ts`).
 */

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

describe('banco fora do ar numa tela', () => {
  it('com a sessão aberta, a raiz e a guarda do painel lançam o erro do banco (o 500 com o código do registro), sem mandar ao login nem apagar o cookie; a casca segue com o .env (TELAS-195, TELAS-402)', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    const { token } = await createSession(gestor.id, {});
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });

    vi.stubEnv('DATABASE_URL', 'postgres://postgres@127.0.0.1:1/nao_existe');
    resetEnvCache();
    await closeDb();
    try {
      for (const [name, attempt] of [
        ['raiz', () => HomePage()],
        ['guarda do painel', () => requireAgency()],
      ] as const) {
        const error: unknown = await attempt().then(
          () => null,
          (caught: unknown) => caught,
        );
        expect(error, name).toBeInstanceOf(Error);
        // Nem redirecionamento (login), nem 403/404: o erro sobe até o error.tsx (500).
        expect(redirectTarget(error), name).toBeNull();
        expect((error as { digest?: unknown }).digest, name).toBeUndefined();
      }
      // A sessão não foi apagada por causa da queda.
      expect(fakeRequest.cookies.get(SESSION_COOKIE)?.value).toBe(token);
      // A casca da página de erro tem a marca do .env.
      expect((await getShellBranding()).name).toBe('Recjota');
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
      await closeDb();
    }

    // O banco voltou: a mesma sessão leva ao painel.
    const back: unknown = await HomePage().then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(redirectTarget(back)).toBe('/painel');
  });
});
