import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { expect, login, test, waitForHydration } from './fixtures';
import { expectNoHorizontalOverflow, suffix } from './planning-helpers';
import {
  E2E_APP_KEY,
  E2E_BACKUP_PATH,
  E2E_OWNER_DATABASE_URL,
  E2E_PORT,
  E2E_REDIS_URL,
  E2E_RUN_NAME,
  E2E_STORAGE_PATH,
} from './run-env';

/**
 * Passo C12 (ESPEC-FASES-2-4, D.3 e A.18), no celular (390 px) e no desktop:
 *
 * - o bloco "Comercial" do painel inicial mostra o orçamento esperando o aceite (título do grupo
 *   com a contagem) e leva ao orçamento;
 * - na "Nova galeria", com contrato assinado que traz o pacote, "Usar o combinado do contrato: 25
 *   fotos, R$ 40,00 a extra" preenche o pacote e a extra sem apagar o que já foi digitado, e os
 *   campos continuam editáveis.
 *
 * Os dados são de um cliente e de um gestor só do teste (tests/e2e/seed-c12.ts). Nenhuma tela
 * ganha rolagem lateral a 390 px nem a 320 px.
 */

const run = promisify(execFile);

interface SeededC12 {
  gestorEmail: string;
  clientUlid: string;
  clientName: string;
  quoteUlid: string;
  quoteTitle: string;
}

async function seed(): Promise<SeededC12> {
  const tag = `c12-${suffix().toLowerCase()}`;
  const { stdout } = await run(
    'npx',
    ['tsx', '--import', './scripts/server-only-hook.mjs', 'tests/e2e/seed-c12.ts', tag],
    {
      env: {
        ...process.env,
        APP_URL: `http://localhost:${E2E_PORT}`,
        APP_KEY: E2E_APP_KEY,
        DATABASE_URL: E2E_OWNER_DATABASE_URL,
        REDIS_URL: E2E_REDIS_URL,
        REDIS_PREFIX: E2E_RUN_NAME,
        STORAGE_PATH: E2E_STORAGE_PATH,
        BACKUP_PATH: E2E_BACKUP_PATH,
        MAIL_DRIVER: 'log',
        LOG_LEVEL: 'error',
      },
      timeout: 60_000,
    },
  );
  const line = stdout.trim().split('\n').at(-1) ?? '';
  return JSON.parse(line) as SeededC12;
}

async function expectNoOverflowAt(page: Page, widths: readonly number[]): Promise<void> {
  const original = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalOverflow(page);
  }
  if (original !== null) {
    await page.setViewportSize(original);
  }
}

test('painel: o bloco "Comercial" mostra o orçamento esperando o aceite e leva até ele', async ({
  page,
}) => {
  const data = await seed();
  await login(page, data.gestorEmail);
  await expect(page).toHaveURL(/\/painel$/);

  const block = page.getByTestId('dashboard-commercial');
  await expect(block.getByRole('heading', { name: 'Comercial' })).toBeVisible();
  const awaiting = block.getByTestId('dashboard-commercial-awaitingAcceptance');
  await expect(awaiting).toContainText('Aguardando aceite · 1');
  await expect(awaiting).toContainText(data.clientName);
  // Sem itens, o grupo não aparece (o contrato assinado não pede ação).
  await expect(block.getByTestId('dashboard-commercial-mineToSign')).toHaveCount(0);
  await expectNoOverflowAt(page, [390, 320]);

  await awaiting.getByRole('link', { name: new RegExp(data.quoteTitle) }).click();
  await expect(page).toHaveURL(new RegExp(`/painel/comercial/orcamentos/${data.quoteUlid}$`));
});

test('Nova galeria: "Usar o combinado do contrato" preenche o pacote e a extra, sem travar a edição', async ({
  page,
}) => {
  const data = await seed();
  await login(page, data.gestorEmail);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/galerias/nova?cliente=${data.clientUlid}`);

  const form = page.getByTestId('gallery-form');
  await form.getByLabel('Título', { exact: true }).fill('Ensaio de verão');
  // O preço vem com o espaço não separável do "R$" (formatBrl): `\s` cobre os dois.
  const offer = form.getByRole('button', {
    name: /^Usar o combinado do contrato: 25 fotos, R\$\s40,00 a extra$/,
  });
  await waitForHydration(offer);
  await expect(form.getByLabel('Fotos incluídas no pacote')).toHaveValue('');
  await expectNoOverflowAt(page, [390, 320]);

  await offer.click();
  await expect(
    form.getByRole('status').filter({ hasText: 'Combinado do contrato aplicado' }),
  ).toBeVisible();
  await expect(form.getByLabel('Fotos incluídas no pacote')).toHaveValue('25');
  await expect(form.getByLabel('Permitir fotos extras')).toBeChecked();
  await expect(form.getByLabel('Preço da foto extra (R$)')).toHaveValue('40,00');
  // O que já estava digitado continua; o pacote segue editável.
  await expect(form.getByLabel('Título', { exact: true })).toHaveValue('Ensaio de verão');
  await form.getByLabel('Fotos incluídas no pacote').fill('30');
  await expect(form.getByLabel('Fotos incluídas no pacote')).toHaveValue('30');
  await expectNoOverflowAt(page, [390, 320]);
});
