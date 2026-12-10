import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import IntegrationsPage from '@/app/painel/integracoes/page';
import ReportsPage from '@/app/painel/relatorios/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Páginas provisórias ("em breve") do painel: o título concorda o verbo com
 * o módulo (B-29). "Os relatórios chega na Fase D" saía porque o componente
 * colava um "chega" fixo depois de qualquer sujeito.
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

  it('Relatórios: sujeito plural leva "chegam" (B-29); Integrações deixou de ser "em breve" (Fase C)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const reports = await html(ReportsPage());
    expect(reports).toContain('Os relatórios chegam na Fase D da nova versão');
    expect(reports).not.toContain('Os relatórios chega ');
    expect(reports).toContain('Enquanto isso, faça esta tarefa no sistema atual');

    const integrations = await html(IntegrationsPage());
    expect(integrations).not.toContain('A tela de integrações chega');
    expect(integrations).toContain('Nenhuma conta conectada');
  });
});
