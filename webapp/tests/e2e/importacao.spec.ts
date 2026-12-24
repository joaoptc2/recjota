import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ulid as newUlid } from 'ulid';
import { expect, login, test } from './fixtures';
import { suffix, withDatabase } from './planning-helpers';

/**
 * Login de quem veio do Laravel pelo importador (Fase D, passo D4a; ARQUITETURA §31): a senha
 * fica com o hash bcrypt `$2y$12$` do `Hash::make` (fixture gerada pelo PHP em
 * tests/fixtures/laravel/crypto.json), a tela de login aceita a senha antiga e o primeiro login
 * certo regrava o hash em argon2id. O usuário é gravado como o importador grava (mesmas colunas,
 * hash intocado).
 */

const laravel = JSON.parse(
  readFileSync(path.resolve('tests/fixtures/laravel/crypto.json'), 'utf8'),
) as { bcrypt: { plaintext: string; hash: string } };

async function importedUser(): Promise<{ id: number; email: string }> {
  const email = `importado-${suffix()}@agencia-e2e.test`;
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into users (ulid, name, email, email_verified_at, password, type, role, timezone,
         locale, is_active)
       values ($1, $2, $3, now(), $4, 'agency', 'gestor', 'America/Sao_Paulo', 'pt_BR', true)
       returning id`,
      [newUlid(), `Pessoa importada ${suffix()}`, email, laravel.bcrypt.hash],
    );
    return { id: Number(rows[0]?.id), email };
  });
}

async function passwordHashOf(id: number): Promise<string> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ password: string }>(
      'select password from users where id = $1',
      [id],
    );
    return rows[0]?.password ?? '';
  });
}

test('usuário importado do Laravel entra pela tela com a senha antiga (hash bcrypt $2y$); o primeiro login regrava o hash em argon2id, a senha errada continua recusada e a mesma senha vale depois', async ({
  page,
}) => {
  const user = await importedUser();

  // Senha errada: a mensagem do Laravel, e o hash antigo fica como estava.
  await login(page, user.email, 'senha-errada-do-laravel');
  await expect(page.getByText('E-mail ou senha incorretos.')).toBeVisible();
  await expect(page).toHaveURL(/\/entrar$/);
  expect(await passwordHashOf(user.id)).toBe(laravel.bcrypt.hash);

  // A senha de antes da troca entra.
  await login(page, user.email, laravel.bcrypt.plaintext);
  await expect(page).toHaveURL(/\/painel$/);
  await expect(page).toHaveTitle('Painel — Agência Demo');
  // O foco vai ao título da página, como em todo login (ARQUITETURA §15), nunca ao <body>.
  await expect(page.getByRole('heading', { level: 1, name: 'Painel' })).toBeFocused();
  await expect.poll(() => passwordHashOf(user.id)).toMatch(/^\$argon2id\$/);

  // Outra sessão (cookies limpos): a mesma senha entra, agora pelo hash novo.
  await page.context().clearCookies();
  await login(page, user.email, laravel.bcrypt.plaintext);
  await expect(page).toHaveURL(/\/painel$/);
  expect(await passwordHashOf(user.id)).toMatch(/^\$argon2id\$/);
});
