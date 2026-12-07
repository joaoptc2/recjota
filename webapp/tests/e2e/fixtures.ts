import { createHash } from 'node:crypto';
import { test as base, expect, type Locator, type Page } from '@playwright/test';

/**
 * Base dos testes e2e: usuários do seed de demonstração (src/server/db/seed.ts)
 * e uma guarda que falha o teste se o navegador acusar violação de CSP ou
 * erro de JavaScript — garante que o Next, o script de tema e o service
 * worker funcionam sob o CSP com nonce.
 */
export const DEMO_PASSWORD = 'senha-demo-2026';

export const DEMO = {
  owner: { name: 'Ana Owner', email: 'owner@agencia.test' },
  gestor: { name: 'Gabriel Gestor', email: 'gestor@agencia.test' },
  criador: { name: 'Carla Criadora', email: 'criador@agencia.test' },
  acmeAdmin: { name: 'Marcos da Acme', email: 'aprovador@acme.test' },
} as const;

/**
 * Usuários só do e2e (scripts/e2e-db.ts, fora do seed): um admin (o seed não
 * tem) e um alvo de desativar/reativar por projeto, para os dois projetos
 * não disputarem o mesmo registro.
 */
export const E2E_USERS = {
  admin: { name: 'Alice Admin', email: 'admin@agencia.test' },
  /** Criador que nenhum teste vincula a cliente (Novo post sem cliente, post alheio → 403). */
  noClient: { name: 'Criador Sem Cliente', email: 'sem-cliente@agencia.test' },
  /** Criador com nome (120) e e-mail longos sem espaço: telas que não podem alargar. */
  longNames: {
    name: 'Zz_Pessoa_Com_Nome_Longo_'.padEnd(120, 'n'),
    email:
      'pessoa.com.um.endereco.de.email.bem.comprido@agencia-de-marketing-com-dominio-longo.test',
  },
  toggleTarget: (project: string) => {
    const label = project === 'mobile' ? 'Mobile' : 'Desktop';
    return { name: `Alvo ${label}`, email: `alvo-${label.toLowerCase()}@agencia.test` };
  },
} as const;

/** Dados do composer só do e2e (scripts/e2e-db.ts): segunda conta e conjunto de hashtags do Acme. */
export const E2E_POSTS = {
  client: 'Acme Café',
  account: 'acmecafe',
  extraAccount: 'acmecafe_loja',
  hashtagSet: { name: 'Café da manhã', hashtags: '#cafe #manha #acme' },
} as const;

export const test = base.extend<{ browserProblems: string[] }>({
  /**
   * IP próprio de cada teste no X-Forwarded-For (faixa de testes
   * 198.18.0.0/15), que o servidor lê como leria o que o Caddy acrescenta: o
   * limite de 20 logins por minuto por IP vale por teste. Com um IP por
   * projeto, a suíte passava de 20 logins num minuto ao ficar mais rápida ou
   * ganhar testes, e o último login caía em "Muitas tentativas".
   */
  extraHTTPHeaders: async ({ extraHTTPHeaders }, use, testInfo) => {
    const digest = createHash('sha256')
      .update(`${testInfo.project.name}\0${testInfo.testId}\0${testInfo.retry}`)
      .digest();
    await use({ ...extraHTTPHeaders, 'X-Forwarded-For': `198.18.${digest[0]}.${digest[1]}` });
  },
  browserProblems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('console', (message) => {
        const text = message.text();
        if (message.type() === 'error' && /Content Security Policy|Refused to/i.test(text)) {
          problems.push(text);
        }
      });
      page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
      await use(problems);
      expect(problems, 'violações de CSP ou erros de JavaScript no navegador').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export async function login(page: Page, email: string, password = DEMO_PASSWORD): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

/**
 * Espera o React hidratar o elemento (ligar os eventos) antes de interagir.
 * O HTML do servidor chega antes do JavaScript: um clique num botão de
 * componente cliente (ex.: "Nova pasta", que abre um diálogo) ou uma
 * digitação num campo controlado antes da hidratação se perde, e sob carga
 * isso reprovava o teste. O React marca o nó hidratado com uma propriedade
 * `__reactProps$<id>`.
 */
export async function waitForHydration(locator: Locator): Promise<void> {
  await expect
    .poll(() =>
      locator.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith('__reactProps$')),
      ),
    )
    .toBe(true);
}

export function isMobile(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1024) < 640;
}
