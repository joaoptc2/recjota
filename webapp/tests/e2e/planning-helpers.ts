import { randomBytes, randomInt } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import pg from 'pg';
import { ulid as newUlid } from 'ulid';
import { DEMO, expect } from './fixtures';
import { E2E_OWNER_DATABASE_URL } from './run-env';

/**
 * Apoio dos e2e de tarefas e planejamento (passo C3): cada teste grava os
 * próprios dados direto no banco do e2e, num **cliente próprio** (com sufixo
 * aleatório; o nome começa depois de "Acme" e "Bonsai", para o cliente padrão
 * das outras telas não mudar), e nunca depende da data do dia.
 */

export const SAO_PAULO = 'America/Sao_Paulo';

export function suffix(): string {
  return randomBytes(3).toString('hex');
}

/** Ano bem no futuro, sorteado: o mês só tem os dados do teste. */
export function futureYear(): number {
  return randomInt(2200, 9000);
}

export async function withDatabase<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: E2E_OWNER_DATABASE_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/**
 * Proprietário só do teste (a senha é a do seed): os limites por pessoa — 30 convites por hora,
 * 5 exportações LGPD a cada 10 minutos — não somam entre os testes, as repetições
 * (`--repeat-each`) e os workers, como somavam no owner do seed (revisão E3,
 * E2E-CLIENTES-COTA-CONVITE).
 */
export async function ownerOfTest(label: string): Promise<string> {
  const email = `owner-${label}-${suffix()}@agencia-e2e.test`;
  await withDatabase((db) =>
    db.query(
      `insert into users (ulid, name, email, email_verified_at, password, type, role, timezone,
         locale, is_active)
       select $1, $2, $3, now(), password, 'agency', 'owner', 'America/Sao_Paulo', 'pt_BR', true
         from users where email = $4`,
      [newUlid(), `Owner ${label} ${suffix()}`, email, DEMO.owner.email],
    ),
  );
  return email;
}

/**
 * Pessoa da equipe só do teste (criador, ativa, com sufixo aleatório): alvo de desativar/reativar
 * que nenhum outro teste, repetição (`--repeat-each`) ou worker toca (revisão E4; antes era um alvo
 * fixo por projeto do Playwright, e as repetições em paralelo se atropelavam). Com `lastInList`, o
 * nome começa com "Zzz" e a linha fica no fim da lista de Configurações (em ordem de nome), abaixo
 * da área visível (revisão E5); com `role`, outro papel da agência.
 */
export async function agencyMemberOfTest(
  label: string,
  options: { lastInList?: boolean; role?: 'criador' | 'owner' } = {},
): Promise<{ name: string; email: string }> {
  const tag = suffix();
  const person = {
    name: `${options.lastInList ? 'Zzz' : 'Alvo'} ${label} ${tag}`,
    email: `alvo-${label}-${tag}@agencia-e2e.test`,
  };
  await withDatabase((db) =>
    db.query(
      `insert into users (ulid, name, email, email_verified_at, password, type, role, timezone,
         locale, is_active)
       select $1, $2, $3, now(), password, 'agency', $5, 'America/Sao_Paulo', 'pt_BR', true
         from users where email = $4`,
      [newUlid(), person.name, person.email, DEMO.owner.email, options.role ?? 'criador'],
    ),
  );
  return person;
}

export interface E2eClient {
  id: number;
  ulid: string;
  name: string;
}

/** Cliente próprio do teste, vinculado aos usuários do seed pedidos (por e-mail). */
export async function planningClient(
  name: string,
  members: Array<{ email: string; role: string }> = [
    { email: DEMO.gestor.email, role: 'gestor' },
    { email: DEMO.criador.email, role: 'criador' },
  ],
): Promise<E2eClient> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string; ulid: string }>(
      `insert into clients (ulid, name, timezone, status) values ($1, $2, $3, 'active')
       returning id, ulid`,
      [newUlid(), name, SAO_PAULO],
    );
    const client = { id: Number(rows[0]?.id), ulid: String(rows[0]?.ulid), name };
    for (const member of members) {
      await db.query(
        `insert into client_user (client_id, user_id, role)
         select $1, id, $3 from users where email = $2`,
        [client.id, member.email, member.role],
      );
    }
    return client;
  });
}

export async function userId(email: string): Promise<number> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>('select id from users where email = $1', [
      email,
    ]);
    return Number(rows[0]?.id);
  });
}

export async function insertTask(seed: {
  clientId: number;
  title: string;
  status?: string;
  assigneeId?: number | null;
  dueAt?: string | null;
}): Promise<string> {
  const ulid = newUlid();
  await withDatabase((db) =>
    db.query(
      `insert into tasks (ulid, client_id, title, status, priority, assignee_id, due_at)
       values ($1, $2, $3, $4, 'normal', $5, $6)`,
      [
        ulid,
        seed.clientId,
        seed.title,
        seed.status ?? 'todo',
        seed.assigneeId ?? null,
        seed.dueAt ?? null,
      ],
    ),
  );
  return ulid;
}

/** A página não ganhou rolagem lateral (nome longo sem espaço não alarga a tela). */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBe(0);
}

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error('elemento sem caixa na tela');
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Arrastar com o mouse (desktop): pressiona o puxador, anda em passos, solta no alvo. */
export async function mouseDrag(page: Page, from: Locator, to: Locator): Promise<void> {
  await from.scrollIntoViewIfNeeded();
  const start = await center(from);
  const end = await center(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y + 8, { steps: 4 });
  await page.mouse.move(end.x, end.y, { steps: 16 });
  await page.mouse.up();
}

/** Arrastar com o dedo (celular): toques de verdade pelo protocolo do Chromium. */
export async function touchDrag(page: Page, from: Locator, to: Locator): Promise<void> {
  const start = await center(from);
  const end = await center(to);
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    const steps = 16;
    for (let i = 1; i <= steps; i++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          {
            x: start.x + ((end.x - start.x) * i) / steps,
            y: start.y + ((end.y - start.y) * i) / steps,
          },
        ],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await cdp.detach();
  }
}
