import type { BrowserContext, Page } from '@playwright/test';
import { textContrast } from './contrast-helpers';
import { expect, test } from './fixtures';

/**
 * PWA sem conexão (Fase E, passo E3; ARQUITETURA §15, "Sem conexão no app instalado"). O app
 * instalado (manifesto com `display: standalone`) não tem barra de endereço nem botão de
 * recarregar, e no iPhone não há puxar para atualizar: a página "Sem conexão" do service worker
 * dizia "tente de novo" sem nenhum jeito de tentar — a pessoa ficava presa até fechar o app à
 * força. Agora a página tem o link "Tentar de novo" e abre sozinha quando a conexão volta.
 */

/** Espera o service worker do app controlar a página (registrado só em produção, como no e2e). */
async function waitForServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // A primeira visita só passa a ser controlada depois do `clients.claim()` da ativação.
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
}

/** Fica sem rede e abre um endereço do app: o service worker responde a página "Sem conexão". */
async function openOffline(context: BrowserContext, page: Page, path: string): Promise<void> {
  await context.setOffline(true);
  await page.goto(path);
  await expect(page).toHaveTitle('Sem conexão');
}

for (const scheme of ['light', 'dark'] as const) {
  test(`sem conexão (${scheme}): a página do service worker tem "Tentar de novo" pelo teclado, contraste nos dois temas e abre sozinha quando a conexão volta`, async ({
    page,
    context,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/entrar');
    await waitForServiceWorker(page);

    try {
      await openOffline(context, page, '/entrar?de=offline');
      const card = page.getByRole('alert');
      await expect(card.getByRole('heading', { level: 1 })).toHaveText('Você está sem internet');
      await expect(card).toContainText(
        'confira o Wi-Fi ou os dados móveis e toque em "Tentar de novo". Quando a conexão voltar, a página abre sozinha.',
      );
      const retry = page.getByRole('link', { name: 'Tentar de novo' });
      await expect(retry).toBeVisible();
      // O mesmo endereço (href vazio): tentar de novo abre a página que a pessoa queria.
      await expect(retry).toHaveAttribute('href', '');

      // Pelo teclado: a primeira parada do Tab é o link, com o contorno de foco visível.
      await page.keyboard.press('Tab');
      await expect(retry).toBeFocused();
      expect(
        await retry.evaluate((element) => getComputedStyle(element).outlineStyle),
        'contorno do foco',
      ).toBe('solid');

      // Contraste (4,5:1) no tema do sistema e no tema salvo pelo botão de tema do app.
      expect(await textContrast(retry), 'contraste do link').toBeGreaterThanOrEqual(4.5);
      expect(
        await textContrast(card.locator('small')),
        'contraste do "Sem conexão"',
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        await textContrast(card.locator('p').first()),
        'contraste do texto',
      ).toBeGreaterThanOrEqual(4.5);

      // O tema salvo no app (o oposto do sistema) vale também aqui.
      const saved = scheme === 'light' ? 'dark' : 'light';
      await page.evaluate((theme) => localStorage.setItem('recjota:theme', theme), saved);
      await page.reload();
      await expect(page).toHaveTitle('Sem conexão');
      const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      expect(background, 'fundo do tema salvo').toBe(
        saved === 'dark' ? 'rgb(2, 6, 23)' : 'rgb(248, 250, 252)',
      );
      expect(await textContrast(retry), 'contraste do link (tema salvo)').toBeGreaterThanOrEqual(
        4.5,
      );
      expect(
        await textContrast(page.getByRole('alert').locator('small')),
        'contraste do "Sem conexão" (tema salvo)',
      ).toBeGreaterThanOrEqual(4.5);
      await page.evaluate(() => localStorage.removeItem('recjota:theme'));

      // "Tentar de novo" ainda sem rede: a mesma página, sem erro do navegador.
      await page.getByRole('link', { name: 'Tentar de novo' }).click();
      await expect(page).toHaveTitle('Sem conexão');
      await expect(page).toHaveURL(/\/entrar\?de=offline$/);

      // A conexão volta: a página abre sozinha (o evento `online` e a conferência do servidor,
      // repetida em 1 s, 2 s… se o servidor ainda não respondeu), sem toque nenhum.
      await context.setOffline(false);
      await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible({ timeout: 15_000 });
      await expect(page).toHaveURL(/\/entrar\?de=offline$/);
      await expect(page).not.toHaveTitle('Sem conexão');
    } finally {
      await context.setOffline(false);
    }
  });
}

test('manifesto do PWA: nome curto que cabe sob o ícone (palavra inteira) e sem travar a orientação', async ({
  request,
}) => {
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  // "Agência Demo" (12 caracteres) cabe inteiro sob o ícone.
  expect(manifest.short_name).toBe('Agência Demo');
  // Sem `orientation`: o app instalado gira com o aparelho (WCAG 1.3.4), como o site.
  expect(manifest).not.toHaveProperty('orientation');
});
