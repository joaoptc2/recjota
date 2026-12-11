import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import IntegrationsPage from '@/app/painel/integracoes/page';
import ReportsPage from '@/app/painel/relatorios/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Páginas e blocos provisórios ("em breve") do painel: o título concorda o
 * verbo com o módulo (B-29). "Os relatórios chega na Fase D" saía porque o
 * componente colava um "chega" fixo depois de qualquer sujeito.
 */

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

async function html(element: Promise<unknown>): Promise<string> {
  return renderToStaticMarkup((await element) as Parameters<typeof renderToStaticMarkup>[0]);
}

describe('páginas "em breve" do painel', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('Relatórios: o bloco do PDF (passo D2) leva "chegam" com o sujeito plural (B-29); Integrações deixou de ser "em breve" (Fase C)', async () => {
    await createClient({ name: 'Acme Café' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const reports = await html(ReportsPage({ searchParams: Promise.resolve({}) }));
    expect(reports).toContain('Relatórios em PDF');
    expect(reports).toContain('Os relatórios em PDF chegam na Fase D da nova versão');
    expect(reports).not.toContain('Os relatórios em PDF chega ');
    expect(reports).toContain('Enquanto isso, faça isso no sistema atual');
    // Nada de botão quebrado: o PDF ainda não se gera nem se baixa por aqui.
    expect(reports).not.toContain('Gerar PDF');
    expect(reports).not.toContain('Baixar PDF');

    const integrations = await html(IntegrationsPage());
    expect(integrations).not.toContain('A tela de integrações chega');
    expect(integrations).toContain('Nenhuma conta conectada');
  });
});
