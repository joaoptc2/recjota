import { createECDH, randomBytes } from 'node:crypto';
import type { BrowserContext, Page } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import { expect } from './fixtures';
import { suffix, withDatabase } from './planning-helpers';

/**
 * Apoio dos e2e do painel inicial e dos avisos (Web Push, passo D3): usuário
 * da agência só do teste, vinculado só aos clientes do teste (o painel dele
 * mostra só o que o teste gravou), e a inscrição de push imitada no
 * navegador.
 */

export interface E2eAgencyUser {
  id: number;
  email: string;
}

/** Usuário da agência só do teste (a senha é a do seed), vinculado aos clientes pedidos. */
export async function agencyUser(
  role: 'gestor' | 'criador',
  clientIds: number[],
): Promise<E2eAgencyUser> {
  const email = `${role}-painel-${suffix()}@agencia-e2e.test`;
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into users (ulid, name, email, email_verified_at, password, type, role, timezone,
         locale, is_active)
       select $1, $2, $3, now(), password, 'agency', $4, 'America/Sao_Paulo', 'pt_BR', true
         from users where email = 'gestor@agencia.test'
       returning id`,
      [newUlid(), `Pessoa do painel ${suffix()}`, email, role],
    );
    const id = Number(rows[0]?.id);
    for (const clientId of clientIds) {
      await db.query('insert into client_user (client_id, user_id, role) values ($1, $2, $3)', [
        clientId,
        id,
        role,
      ]);
    }
    return { id, email };
  });
}

export async function subscriptionsOf(userId: number): Promise<string[]> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ endpoint: string }>(
      'select endpoint from push_subscriptions where user_id = $1',
      [userId],
    );
    return rows.map((row) => row.endpoint);
  });
}

/**
 * Imita a inscrição de Web Push do navegador (o Chromium do e2e não fala com
 * o serviço de push): `subscribe`/`getSubscription` devolvem uma inscrição
 * com endereço do FCM só do teste e chaves P-256 válidas, guardada no
 * `localStorage` para sobreviver à recarga. Nada sai para a rede.
 */
export async function fakePushManager(context: BrowserContext): Promise<string> {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const subscription = {
    endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${randomBytes(10).toString('hex')}`,
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
  await context.addInitScript((fake) => {
    const KEY = 'e2e-push-inscrito';
    if (!('PushManager' in window)) return;
    const make = () => ({
      endpoint: fake.endpoint,
      expirationTime: null,
      options: { userVisibleOnly: true, applicationServerKey: null },
      getKey: () => null,
      toJSON: () => ({
        endpoint: fake.endpoint,
        expirationTime: null,
        keys: { p256dh: fake.p256dh, auth: fake.auth },
      }),
      unsubscribe: () => {
        localStorage.removeItem(KEY);
        return Promise.resolve(true);
      },
    });
    PushManager.prototype.subscribe = function subscribe() {
      localStorage.setItem(KEY, '1');
      return Promise.resolve(make() as unknown as PushSubscription);
    };
    PushManager.prototype.getSubscription = function getSubscription() {
      return Promise.resolve(
        localStorage.getItem(KEY) ? (make() as unknown as PushSubscription) : null,
      );
    };
  }, subscription);
  return subscription.endpoint;
}

export async function pushToggle(page: Page) {
  const toggle = page.getByTestId('push-toggle');
  await expect(toggle).toBeVisible();
  return toggle;
}

/** Vence (no banco) as sessões do usuário, como 30 dias sem uso fariam. */
export async function expireSessionsOf(userId: number): Promise<void> {
  await withDatabase(async (db) => {
    await db.query(
      "update sessions set expires_at = now() - interval '1 minute' where user_id = $1",
      [userId],
    );
  });
}

/** O navegador ainda guarda a inscrição imitada por `fakePushManager`? */
export async function browserStillSubscribed(page: Page): Promise<boolean> {
  return page.evaluate(() => localStorage.getItem('e2e-push-inscrito') !== null);
}
