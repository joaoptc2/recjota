import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { Locator, Page } from '@playwright/test';
import { Redis } from 'ioredis';
import { hmacOtpForApp } from './app-crypto';
import { lockContractorCnpjShared } from './contractor-lock';
import { expect, waitForHydration } from './fixtures';
import { expectNoHorizontalOverflow, suffix, withDatabase } from './planning-helpers';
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
 * Apoio dos e2e do comercial (ESPEC-FASES-2-4, D.3, passos C11a e C13): o orçamento enviado de
 * verdade num processo à parte (`tests/e2e/seed-quote.ts`), o código conhecido semeado no desafio
 * (A.5, `hmacOtpForApp`), o aceite pelo link e as larguras sem rolagem lateral.
 *
 * O e-mail do e2e vai para o driver `log` e o código nunca é gravado: depois do "Enviar código", o
 * spec troca o HMAC do último desafio aberto do e-mail pelo de um código conhecido.
 */

const run = promisify(execFile);

export const KNOWN_CODE = '246813';

/** Quem aceita pelo link (PJ de teste: sócia com poderes; CPF válido). */
export const ACCEPTOR = Object.freeze({
  name: 'Ana Souza',
  cpf: '529.982.247-25',
  role: 'Sócia-administradora',
});

export type SeedMode = 'sent' | 'expired' | 'superseded' | 'contract';

export interface SeededQuote {
  /** Token do link da versão 1 (no modo `superseded`, o link substituído). */
  token: string;
  /** Token do link da versão viva (igual a `token`, menos no modo `superseded`). */
  currentToken: string;
  quoteUlid: string;
  clientUlid: string;
  clientName: string;
  number: string;
  recipientEmail: string;
  clientAdminEmail: string;
  viewerEmail: string;
}

/** Marca curta e única do teste (letras minúsculas e números), para nomes e e-mails. */
export function commercialTag(prefix: string): string {
  return `${prefix}-${suffix()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')}${suffix()}`.slice(0, 40);
}

/**
 * Roda um script de preparo do e2e (`tests/e2e/seed-*.ts`) num processo à parte, com o tsx e o hook
 * do `server-only`, contra o banco e o Redis do e2e. Devolve a saída padrão.
 */
async function runSeedScript(script: string, args: readonly string[] = []): Promise<string> {
  const { stdout } = await run(
    'npx',
    ['tsx', '--import', './scripts/server-only-hook.mjs', script, ...args],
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
        AGENCY_NAME: 'Agência Demo',
      },
      timeout: 60_000,
    },
  );
  return stdout;
}

/**
 * Envia um orçamento de verdade (`sendQuote`) num processo à parte, com o banco do e2e. Antes, pega
 * a trava compartilhada do CNPJ da contratada (tests/e2e/contractor-lock.ts), que vale até o fim do
 * teste: o envio e o que o teste faz depois (gerar e enviar o contrato) nunca pegam o CNPJ em branco
 * do teste de Configurações › Comercial.
 */
export async function seedQuote(mode: SeedMode = 'sent', prefix = 'c13'): Promise<SeededQuote> {
  await lockContractorCnpjShared();
  const tag = commercialTag(prefix);
  const stdout = await runSeedScript('tests/e2e/seed-quote.ts', [tag, mode]);
  const line = stdout.trim().split('\n').at(-1) ?? '';
  return JSON.parse(line) as SeededQuote;
}

/**
 * Troca o HMAC do último desafio aberto do e-mail pelo do código conhecido. Devolve o ULID do
 * desafio (para o teste que o vence de propósito).
 */
export async function seedKnownCode(email: string): Promise<string> {
  let challenge = '';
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
        challenge = ulid;
        return true;
      }),
    )
    .toBe(true);
  return challenge;
}

export async function expectNoOverflowAt(page: Page, widths: readonly number[]): Promise<void> {
  const original = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalOverflow(page);
  }
  if (original !== null) {
    await page.setViewportSize(original);
  }
}

/** Digita o código no `OtpInput` (um campo só, sob as seis caixas). */
export async function typeCode(panel: Locator, code: string): Promise<void> {
  const field = panel.getByLabel('Código de 6 números');
  await field.fill('');
  await field.pressSequentially(code);
}

/** Passo 1 do aceite pelo link: dados, caixas e "Enviar código" (até o passo 2 aparecer). */
export async function fillAcceptanceStep1(page: Page, email: string): Promise<Locator> {
  const actions = page.getByTestId('quote-actions');
  await waitForHydration(actions.getByRole('button', { name: 'Aceitar orçamento' }));
  await actions.getByRole('button', { name: 'Aceitar orçamento' }).click();
  const form = page.getByTestId('quote-accept-form');
  await expect(form).toBeVisible();
  await form.getByLabel('Seu nome completo').fill(ACCEPTOR.name);
  await form.getByLabel('Seu CPF').fill(ACCEPTOR.cpf);
  await form.getByLabel('Seu cargo na empresa').fill(ACCEPTOR.role);
  await form.getByLabel('Seu e-mail (o código vai para ele)').fill(email);
  for (const box of await form.getByRole('checkbox').all()) {
    await box.check();
  }
  return form;
}

/** Aceite inteiro pelo link (passo 1, código conhecido, comprovante). */
export async function acceptByLink(page: Page, token: string, email: string): Promise<void> {
  await page.goto(`/orcamento/${token}`);
  const form = await fillAcceptanceStep1(page, email);
  await form.getByRole('button', { name: 'Enviar código' }).click();
  const codeStep = page.getByTestId('quote-accept-code');
  await expect(codeStep).toBeVisible();
  await seedKnownCode(email);
  await typeCode(codeStep, KNOWN_CODE);
  await codeStep.getByRole('button', { name: 'Confirmar aceite' }).click();
  await expect(page.getByTestId('quote-accept-done')).toBeVisible();
}

/** O link que vai no texto do WhatsApp (`https://wa.me/...?text=...<link>`). */
export function linkInWhatsApp(href: string, prefix: '/orcamento/' | '/contrato/'): string {
  const text = new URL(href).searchParams.get('text') ?? '';
  const match = new RegExp(`https?://\\S+${prefix.replace(/\//g, '\\/')}[A-Za-z0-9_-]+`).exec(text);
  if (match === null) {
    throw new Error(`O texto do WhatsApp não traz o link ${prefix}: ${text}`);
  }
  return match[0];
}

/**
 * CNPJ válido na contratada (Configurações › Comercial do banco do e2e) até o fim do teste: as
 * configurações nascem sem a linha e sem CNPJ (decisão C-D16) e, sem um válido, o envio do orçamento
 * e do contrato bloqueia. Pega a trava compartilhada do CNPJ (tests/e2e/contractor-lock.ts: o teste
 * do CNPJ em branco espera este teste terminar, e este espera aquele) e então cria a linha quando
 * falta e grava o CNPJ fictício quando o gravado não vale, como o `seed-quote.ts`
 * (tests/e2e/seed-contractor.ts). Idempotente. Chame antes do primeiro passo que depende do CNPJ.
 */
export async function ensureValidContractor(): Promise<void> {
  await lockContractorCnpjShared();
  await runSeedScript('tests/e2e/seed-contractor.ts');
}

/**
 * Zera o limite `agency-otp` (5 códigos por hora por pessoa) do representante da RecJota antes de
 * "Assinar pela RecJota". O representante do e2e é fixo (o dono DEMO; ver comercial-contrato) e o
 * limite é por usuário, não por teste: com `--repeat-each`, os dois projetos e novas rodadas contra
 * o mesmo servidor (`E2E_REUSE_SERVER=1`), a 6ª assinatura da hora dava 429. A chave é a do
 * `rateLimitKey` do servidor (`<REDIS_PREFIX>:rl:<nome>:<sha256 da chave>`).
 */
export async function resetAgencyOtpLimit(email: string): Promise<void> {
  const userId = await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: number }>('select id from users where email = $1', [
      email,
    ]);
    return rows[0]?.id;
  });
  if (userId === undefined) {
    throw new Error(`Usuário ${email} não existe no banco do e2e.`);
  }
  const hashed = createHash('sha256').update(`user:${userId}`).digest('hex');
  const redis = new Redis(E2E_REDIS_URL, { maxRetriesPerRequest: null });
  try {
    await redis.del(`${E2E_RUN_NAME}:rl:agency-otp:${hashed}`);
  } finally {
    redis.disconnect();
  }
}
