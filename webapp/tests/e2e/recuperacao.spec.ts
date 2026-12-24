import { expect, test } from './fixtures';

test('esqueci a senha responde sempre a mesma mensagem e volta ao login', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByRole('link', { name: 'Esqueci a senha' }).click();
  await expect(page).toHaveURL(/\/esqueci-a-senha$/);
  await expect(page).toHaveTitle('Recuperar senha — Agência Demo');
  await expect(page.getByText('Enviaremos um link para você criar uma nova senha')).toBeVisible();

  await page.getByRole('button', { name: 'Enviar link' }).click();
  await expect(page.getByText('Informe seu e-mail.')).toBeVisible();

  await page.getByLabel('E-mail').fill('ninguem@exemplo.test');
  await page.getByRole('button', { name: 'Enviar link' }).click();
  await expect(
    page.getByText('Se este e-mail estiver cadastrado, enviamos um link para redefinir a senha.'),
  ).toBeVisible();

  await page.getByRole('link', { name: 'Voltar ao login' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
});

test('link de redefinição inválido explica o que fazer, mantendo o e-mail', async ({ page }) => {
  await page.goto(`/redefinir-senha/${'x'.repeat(64)}?email=owner%40agencia.test`);
  await expect(page).toHaveTitle('Nova senha — Agência Demo');
  await expect(page.getByLabel('E-mail')).toHaveValue('owner@agencia.test');
  await page.getByLabel('Nova senha', { exact: true }).fill('nova-senha-123');
  await page.getByLabel('Confirme a nova senha').fill('nova-senha-123');
  await page.getByRole('button', { name: 'Redefinir senha' }).click();
  await expect(
    page.getByText('Não foi possível redefinir a senha. O link pode ter expirado — peça um novo.'),
  ).toBeVisible();
  await expect(page.getByLabel('E-mail')).toHaveValue('owner@agencia.test');
});

test('convite inválido e primeiro acesso com usuários existentes respondem 404', async ({
  page,
}) => {
  const invitation = await page.goto(`/convite/${'y'.repeat(64)}`);
  expect(invitation?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Página não encontrada' })).toBeVisible();

  await expect(page).toHaveTitle('Página não encontrada — Agência Demo');

  const firstAccess = await page.goto('/primeiro-acesso');
  expect(firstAccess?.status()).toBe(404);
  await expect(page).toHaveTitle('Página não encontrada — Agência Demo');
});
