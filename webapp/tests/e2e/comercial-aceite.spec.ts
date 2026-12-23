import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Locator, Page } from '@playwright/test';
import { hmacOtpForApp } from './app-crypto';
import { expect, isMobile, login, test, waitForHydration } from './fixtures';
import { expectNoHorizontalOverflow, suffix, withDatabase } from './planning-helpers';
import {
  E2E_APP_KEY,
  E2E_BACKUP_PATH,
  E2E_DATABASE_URL,
  E2E_PORT,
  E2E_REDIS_URL,
  E2E_RUN_NAME,
  E2E_STORAGE_PATH,
} from './run-env';

/**
 * Aceite do orçamento pela tela (ESPEC-FASES-2-4, D.3 e G.2.5; passo C11a), no celular (390 px) e
 * no desktop:
 *
 * - link público: documento com a marca, "Aceitar orçamento", passo 1 (dados e caixas), código
 *   errado (conta a tentativa e diz quantas restam), código certo (comprovante) e a página do link
 *   mostrando o aceite;
 * - orçamento vencido: a página diz que venceu e oferece "Pedir versão atualizada";
 * - portal: o client_admin vê o cartão "Orçamento ou contrato aguardando você" no "Seu painel",
 *   abre "Contratos", a página do orçamento e aceita com o código no e-mail da conta.
 *
 * O e-mail do e2e vai para o driver `log` e o código nunca é gravado: depois do "Enviar código", o
 * spec troca o HMAC do desafio pelo de um código conhecido (A.5, `hmacOtpForApp`). Nenhuma tela
 * ganha rolagem lateral a 390 px nem a 320 px.
 */

const run = promisify(execFile);

const KNOWN_CODE = '246813';
const ACCEPTOR = { name: 'Ana Souza', cpf: '529.982.247-25', role: 'Sócia-administradora' };

interface SeededQuote {
  token: string;
  quoteUlid: string;
  number: string;
  recipientEmail: string;
  clientAdminEmail: string;
}

/** Envia um orçamento de verdade (`sendQuote`) num processo à parte, com o banco do e2e. */
async function seedQuote(mode: 'sent' | 'expired' = 'sent'): Promise<SeededQuote> {
  const tag = `c11a-${suffix()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')}`.slice(0, 40);
  const args = [
    'tsx',
    '--import',
    './scripts/server-only-hook.mjs',
    'tests/e2e/seed-quote.ts',
    tag,
  ];
  if (mode === 'expired') {
    args.push('expired');
  }
  const { stdout } = await run('npx', args, {
    env: {
      ...process.env,
      APP_URL: `http://localhost:${E2E_PORT}`,
      APP_KEY: E2E_APP_KEY,
      DATABASE_URL: E2E_DATABASE_URL,
      REDIS_URL: E2E_REDIS_URL,
      REDIS_PREFIX: E2E_RUN_NAME,
      STORAGE_PATH: E2E_STORAGE_PATH,
      BACKUP_PATH: E2E_BACKUP_PATH,
      MAIL_DRIVER: 'log',
      LOG_LEVEL: 'error',
      AGENCY_NAME: 'Agência Demo',
    },
    timeout: 60_000,
  });
  const line = stdout.trim().split('\n').at(-1) ?? '';
  return JSON.parse(line) as SeededQuote;
}

/** Troca o HMAC do último desafio aberto do e-mail pelo do código conhecido. */
async function useKnownCode(email: string): Promise<void> {
  await expect
    .poll(() =>
      withDatabase(async (db) => {
        const { rows } = await db.query<{ ulid: string }>(
          `select ulid from commercial_otp_challenges
            where email = $1 and consumed_at is null and invalidated_at is null
            order by created_at desc limit 1`,
          [email.toLowerCase()],
        );
        const ulid = rows[0]?.ulid;
        if (ulid === undefined) {
          return false;
        }
        await db.query('update commercial_otp_challenges set code_hmac = $1 where ulid = $2', [
          hmacOtpForApp(ulid, KNOWN_CODE),
          ulid,
        ]);
        return true;
      }),
    )
    .toBe(true);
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

async function typeCode(panel: Locator, code: string): Promise<void> {
  const field = panel.getByLabel('Código de 6 números');
  await field.fill('');
  await field.pressSequentially(code);
}

test('link público: código errado conta a tentativa; o certo registra o aceite', async ({
  page,
}) => {
  const quote = await seedQuote();
  await page.goto(`/orcamento/${quote.token}`);

  // Título genérico (sem nome nem valor) e o documento com o número.
  await expect(page).toHaveTitle(/^Orçamento · /);
  // O título do resumo; o documento guardado (conferido pelo hash) traz o próprio <h1>.
  await expect(
    page
      .getByTestId('quote-summary')
      .getByRole('heading', { level: 1, name: /Cobertura do evento/ }),
  ).toBeVisible();
  await expect(page.getByText(`ORÇAMENTO ${quote.number}`, { exact: false }).first()).toBeVisible();
  await expect(page.getByTestId('quote-document')).toBeVisible();
  await expect(page.getByTestId('quote-total')).toContainText('R$');
  await expectNoOverflowAt(page, [390, 320]);

  const actions = page.getByTestId('quote-actions');
  await waitForHydration(actions.getByRole('button', { name: 'Aceitar orçamento' }));
  await actions.getByRole('button', { name: 'Aceitar orçamento' }).click();

  const form = page.getByTestId('quote-accept-form');
  await expect(form).toBeVisible();
  await form.getByLabel('Seu nome completo').fill(ACCEPTOR.name);
  await form.getByLabel('Seu CPF').fill(ACCEPTOR.cpf);
  await form.getByLabel('Seu cargo na empresa').fill(ACCEPTOR.role);
  await form.getByLabel('Seu e-mail (o código vai para ele)').fill(quote.recipientEmail);
  for (const box of await form.getByRole('checkbox').all()) {
    await box.check();
  }
  await expectNoOverflowAt(page, [390, 320]);
  await form.getByRole('button', { name: 'Enviar código' }).click();

  const codeStep = page.getByTestId('quote-accept-code');
  await expect(codeStep).toBeVisible();
  await expect(codeStep.getByLabel('Código de 6 números')).toBeFocused();
  await useKnownCode(quote.recipientEmail);
  await expectNoOverflowAt(page, [390, 320]);

  // Errado: o erro aparece no campo, diz quantas tentativas restam e o foco volta ao código.
  await typeCode(codeStep, '000000');
  await codeStep.getByRole('button', { name: 'Confirmar aceite' }).click();
  await expect(codeStep).toContainText('Código incorreto.');
  await expect(codeStep).toContainText('Restam 4 tentativas.');
  await expect(codeStep.getByLabel('Código de 6 números')).toHaveAttribute('aria-invalid', 'true');

  // Certo: comprovante.
  await typeCode(codeStep, KNOWN_CODE);
  await codeStep.getByRole('button', { name: 'Confirmar aceite' }).click();
  const done = page.getByTestId('quote-accept-done');
  await expect(done).toBeVisible();
  await expect(done).toContainText('Pronto, Ana.');
  await expect(done.getByTestId('quote-receipt')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);

  // Reabrir o link mostra o aceite (sem o formulário).
  await page.goto(`/orcamento/${quote.token}`);
  await expect(page.getByTestId('quote-state-accepted')).toBeVisible();
  await expect(page.getByTestId('quote-actions')).toHaveCount(0);
});

test('orçamento vencido: a página diz que venceu e oferece pedir versão atualizada', async ({
  page,
}) => {
  const quote = await seedQuote('expired');
  await page.goto(`/orcamento/${quote.token}`);

  const state = page.getByTestId('quote-state-expired');
  await expect(state).toBeVisible();
  await expect(state).toContainText('Este orçamento venceu');
  await expect(page.getByTestId('quote-actions')).toHaveCount(0);
  await expect(page.getByTestId('quote-document')).toHaveCount(0);
  await expectNoOverflowAt(page, [390, 320]);

  const renewal = page.getByTestId('quote-renewal-form');
  await waitForHydration(renewal.getByRole('button', { name: 'Pedir versão atualizada' }));
  await renewal.getByLabel('Quer deixar um recado? (opcional)').fill('Podemos manter o valor?');
  await renewal.getByRole('button', { name: 'Pedir versão atualizada' }).click();
  await expect(page.getByTestId('quote-renewal-done')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);
});

test('link inexistente: "Orçamento não encontrado" sem dizer o porquê', async ({ page }) => {
  const response = await page.goto('/orcamento/token-que-nao-existe-0000000000000000000000');
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId('quote-not-found')).toBeVisible();
  await expect(page).toHaveTitle(/Orçamento não encontrado/);
  await expectNoOverflowAt(page, [390, 320]);
});

test('portal: cartão no Seu painel, Contratos e aceite com o código da conta', async ({ page }) => {
  const quote = await seedQuote();
  await login(page, quote.clientAdminEmail);
  await expect(page).toHaveURL(/\/portal$/);

  const pending = page.getByTestId('portal-commercial-pending');
  await expect(pending).toContainText('Orçamento ou contrato aguardando você');
  await expect(pending.getByTestId('portal-pending-quote')).toContainText(quote.number);
  await expectNoOverflowAt(page, [390, 320]);

  // "Contratos" fica no menu de cima (desktop) e fora da barra de baixo (celular).
  if (isMobile(page)) {
    await expect(
      page
        .getByRole('navigation', { name: 'Navegação inferior' })
        .getByRole('link', { name: 'Contratos' }),
    ).toHaveCount(0);
  } else {
    await expect(
      page
        .getByRole('navigation', { name: 'Navegação do portal' })
        .getByRole('link', { name: 'Contratos' }),
    ).toBeVisible();
  }
  await pending.getByRole('link', { name: 'Ver todos em Contratos' }).click();
  await expect(page).toHaveURL(/\/portal\/contratos$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Contratos' })).toBeVisible();
  const row = page.getByTestId('portal-quote-row').filter({ hasText: quote.number });
  await expect(row).toContainText('Aguardando sua resposta');
  await expectNoOverflowAt(page, [390, 320]);

  await row.click();
  await expect(page).toHaveURL(new RegExp(`/portal/contratos/orcamentos/${quote.quoteUlid}$`));
  await expect(page).toHaveTitle(new RegExp(`Orçamento ${quote.number.replace('/', '\\/')}`));
  await expect(page.getByTestId('quote-document')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);

  const open = page.getByTestId('quote-accept');
  await waitForHydration(open);
  await open.click();
  const form = page.getByTestId('quote-accept-form');
  await expect(form).toContainText('e-mail da sua conta');
  await form.getByLabel('Seu nome completo').fill(ACCEPTOR.name);
  await form.getByLabel('Seu CPF').fill(ACCEPTOR.cpf);
  await form.getByLabel('Seu cargo na empresa').fill(ACCEPTOR.role);
  for (const box of await form.getByRole('checkbox').all()) {
    await box.check();
  }
  await form.getByRole('button', { name: 'Enviar código' }).click();
  const codeStep = page.getByTestId('quote-accept-code');
  await expect(codeStep).toBeVisible();
  await useKnownCode(quote.clientAdminEmail);
  await typeCode(codeStep, KNOWN_CODE);
  await codeStep.getByRole('button', { name: 'Confirmar aceite' }).click();
  await expect(page.getByTestId('quote-accept-done')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);

  await page.goto('/portal/contratos');
  await expect(
    page.getByTestId('portal-quote-row').filter({ hasText: quote.number }),
  ).toContainText('Aceito');
});
