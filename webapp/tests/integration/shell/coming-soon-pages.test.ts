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
 * Páginas e blocos provisórios ("em breve") do painel. Relatórios (o bloco do PDF, até o passo D2
 * da Fase D) e Integrações (até a Fase C) já não são provisórios; a concordância do verbo com o
 * módulo (B-29: "Os relatórios chega na Fase D" saía com o "chega" fixo) está em
 * tests/unit/ui/client-components.test.tsx.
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

  it('Relatórios e Integrações deixaram de ser "em breve": a seção do PDF (Fase D, passo D2) tem "Mês do PDF" e "Gerar PDF" de verdade, sem o bloco provisório (a concordância do verbo, B-29, fica no teste de unidade dos blocos)', async () => {
    await createClient({ name: 'Acme Café' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const reports = await html(ReportsPage({ searchParams: Promise.resolve({}) }));
    expect(reports).toContain('Relatórios em PDF');
    expect(reports).toContain('Mês do PDF');
    expect(reports).toContain('Gerar PDF');
    expect(reports).not.toContain('chegam na Fase D');
    expect(reports).not.toContain('Enquanto isso, faça isso no sistema atual');

    const integrations = await html(IntegrationsPage());
    expect(integrations).not.toContain('A tela de integrações chega');
    expect(integrations).toContain('Nenhuma conta conectada');
  });
});
