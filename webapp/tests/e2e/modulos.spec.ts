import type { Page } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import { DEMO, expect, isMobile, login, test, waitForHydration } from './fixtures';
import { expectNoHorizontalOverflow, ownerOfTest, suffix, withDatabase } from './planning-helpers';

/**
 * Módulos por usuário (ESPEC-FASE-5, P.5 e P.8; trilha P2), no celular e no desktop: o proprietário
 * abre "Editar acesso" de um gestor, deixa só Galerias e salva; o gestor passa a ver só o Painel e
 * Galerias no menu e recebe o 403 que diz a quem pedir ao abrir outra área pela URL; o
 * proprietário volta a "Todos os módulos que o papel permite" e o menu volta.
 */

/** Gestor só do teste (senha do seed), sem cliente: nenhum outro teste o toca. */
async function gestorOfTest(
  modules: readonly string[] | null = null,
): Promise<{ name: string; email: string }> {
  const tag = suffix();
  const person = { name: `Gestor Módulos ${tag}`, email: `gestor-modulos-${tag}@agencia-e2e.test` };
  await withDatabase((db) =>
    db.query(
      `insert into users (ulid, name, email, email_verified_at, password, type, role, timezone,
         locale, is_active, modules)
       select $1, $2, $3, now(), password, 'agency', 'gestor', 'America/Sao_Paulo', 'pt_BR', true,
         $5::text[]
         from users where email = $4`,
      [newUlid(), person.name, person.email, DEMO.owner.email, modules],
    ),
  );
  return person;
}

/** Os itens do menu da agência (a barra lateral no desktop; a gaveta "Menu" no celular). */
async function menuItems(page: Page): Promise<string[]> {
  if (isMobile(page)) {
    const open = page.getByRole('button', { name: 'Abrir menu' });
    await waitForHydration(open);
    await open.click();
    const nav = page.getByRole('dialog').getByRole('navigation', { name: 'Menu' });
    await expect(nav).toBeVisible();
    const items = await nav.getByRole('link').allInnerTexts();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    return items.map((text) => text.trim());
  }
  const nav = page.getByRole('navigation', { name: 'Navegação principal' });
  await expect(nav).toBeVisible();
  return (await nav.getByRole('link').allInnerTexts()).map((text) => text.trim());
}

async function signOutAndIn(page: Page, email: string): Promise<void> {
  await page.context().clearCookies();
  await login(page, email);
  await expect(page).toHaveURL(/\/painel$/);
}

async function openAccessPage(page: Page, personName: string): Promise<void> {
  await page.goto('/painel/configuracoes');
  const row = page.getByTestId('agency-user').filter({ hasText: personName });
  await expect(row.getByTestId('agency-user-modules')).toBeVisible();
  await row.getByRole('link', { name: `Editar acesso de ${personName}` }).click();
  await expect(page).toHaveURL(/\/painel\/configuracoes\/equipe\/[0-9A-HJKMNP-TV-Z]{26}$/);
  await expect(
    page.getByRole('heading', { level: 1, name: `Acesso de ${personName}` }),
  ).toBeVisible();
}

test('proprietário deixa um gestor só com Galerias: o menu do gestor encolhe, outra área dá 403 com a quem pedir, e "Todos" devolve tudo', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const ownerEmail = await ownerOfTest('modulos');
  const gestor = await gestorOfTest();

  await login(page, ownerEmail);
  await expect(page).toHaveURL(/\/painel$/);
  await openAccessPage(page, gestor.name);
  await expect(page.getByTestId('access-summary')).toHaveText('Todos os módulos');
  await expectNoHorizontalOverflow(page);

  // "Escolher módulos" mostra as caixas; a de Configurações está travada, com o motivo lido junto.
  const custom = page.getByRole('radio', { name: 'Escolher módulos' });
  await waitForHydration(custom);
  await custom.check();
  const settingsBox = page.getByRole('checkbox', { name: 'Configurações e equipe' });
  await expect(settingsBox).toBeDisabled();
  await expect(settingsBox).toHaveAccessibleDescription(
    /O papel Gestor de contas não abre Configurações e equipe\./,
  );

  // Desmarcar Calendário e posts desmarca o que depende dele e avisa.
  await page.getByRole('checkbox', { name: 'Calendário e posts' }).uncheck();
  await expect(page.getByRole('status').filter({ hasText: 'também foram desmarcados' })).toHaveText(
    'Aprovações e Campanhas também foram desmarcados: precisam de Calendário e posts.',
  );
  await expect(page.getByRole('checkbox', { name: 'Aprovações' })).toBeDisabled();
  await expect(page.getByRole('checkbox', { name: 'Aprovações' })).toHaveAccessibleDescription(
    /Precisa de Calendário e posts\./,
  );

  // Fica só Galerias.
  const boxes = page.getByRole('group', { name: 'Escolher módulos' }).getByRole('checkbox');
  for (const box of await boxes.all()) {
    const name = (await box.getAttribute('value')) ?? '';
    if (name !== 'galerias' && (await box.isEnabled()) && (await box.isChecked())) {
      await box.uncheck();
    }
  }
  await expect(page.getByRole('checkbox', { name: 'Galerias' })).toBeChecked();

  // 320 px: nada passa da largura com as caixas abertas.
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: viewport?.height ?? 800 });
  await expectNoHorizontalOverflow(page);
  if (viewport !== null) {
    await page.setViewportSize(viewport);
  }

  const save = page.getByRole('button', { name: 'Salvar módulos' });
  await save.click();
  await expect(
    page.getByText(
      `Módulos de ${gestor.name} salvos. A mudança vale na próxima página que a pessoa abrir.`,
    ),
  ).toBeVisible();
  await expect(page.getByTestId('access-summary')).toHaveText(/^1 de \d+ módulos$/);

  // O gestor: menu só com Painel e Galerias; Financeiro pela URL → 403 dizendo a quem pedir.
  await signOutAndIn(page, gestor.email);
  expect(await menuItems(page)).toEqual(['Painel', 'Galerias']);
  const response = await page.goto('/painel/financeiro');
  expect(response?.status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'Você não tem acesso a isto' })).toBeVisible();
  await expect(
    page.getByText(
      'Se acha que deveria ter acesso, peça a quem cuida da equipe na agência para revisar o seu papel e os seus módulos. Nada foi alterado.',
    ),
  ).toBeVisible();

  // O proprietário devolve "Todos os módulos que o papel permite".
  await signOutAndIn(page, ownerEmail);
  await openAccessPage(page, gestor.name);
  const all = page.getByRole('radio', { name: 'Todos os módulos que o papel permite' });
  await waitForHydration(all);
  await all.check();
  await page.getByRole('button', { name: 'Salvar módulos' }).click();
  await expect(page.getByTestId('access-summary')).toHaveText('Todos os módulos');

  await signOutAndIn(page, gestor.email);
  const items = await menuItems(page);
  expect(items).toContain('Financeiro');
  expect(items).toContain('Galerias');
  expect(items).not.toContain('Configurações');
});

test('trocar o papel de quem tem módulos escolhidos avisa quantos ficam e leva a "Revisar módulos" (LENTE-07)', async ({
  page,
}) => {
  const ownerEmail = await ownerOfTest('modulos-papel');
  const gestor = await gestorOfTest(['clientes', 'galerias', 'financeiro']);
  await login(page, ownerEmail);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');
  const row = page.getByTestId('agency-user').filter({ hasText: gestor.name });
  const role = row.getByLabel(`Papel de ${gestor.name}`);
  await waitForHydration(role);
  await role.selectOption({ label: 'Criador de conteúdo' });
  await row.getByRole('button', { name: 'Mudar papel' }).click();
  const notice = page.getByTestId('page-success');
  await expect(notice).toContainText(`${gestor.name} agora é Criador de conteúdo.`);
  await expect(notice).toContainText('Revise em Editar acesso.');
  const review = notice.getByRole('link', { name: 'Revisar módulos' });
  await expect(review).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await review.click();
  await expect(page).toHaveURL(/\/painel\/configuracoes\/equipe\/[0-9A-HJKMNP-TV-Z]{26}$/);
  await expect(
    page.getByRole('heading', { level: 1, name: `Acesso de ${gestor.name}` }),
  ).toBeVisible();
});

test('a própria pessoa abre "Acesso de" só para ler, com o motivo e sem "Salvar módulos"', async ({
  page,
}) => {
  const ownerEmail = await ownerOfTest('modulos-proprio');
  const ownUlid = await withDatabase(async (db) => {
    const result = await db.query<{ ulid: string }>('select ulid from users where email = $1', [
      ownerEmail,
    ]);
    return result.rows[0]?.ulid ?? '';
  });
  await login(page, ownerEmail);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');
  const self = page.getByTestId('agency-user').filter({ hasText: '(você)' });
  await expect(self.getByTestId('agency-user-modules')).toHaveText('Todos os módulos');
  await expect(self.getByRole('link', { name: /Editar acesso/ })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  await page.goto(`/painel/configuracoes/equipe/${ownUlid}`);
  await expect(page.getByRole('heading', { level: 1, name: /^Acesso de / })).toBeVisible();
  await expect(page.getByText('O proprietário sempre tem todos os módulos.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar módulos' })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});
