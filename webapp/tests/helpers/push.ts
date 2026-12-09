import { createECDH, randomBytes } from 'node:crypto';
import { afterEach, beforeEach } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { createSession, type SessionRow } from '@/server/auth/session';
import { resetEnvCache } from '@/server/lib/env';
import { subscribeToPush } from '@/server/modules/notifications/actions/push-subscriptions';
import { contextFor } from './auth';
import type { UserRow } from './factories';

/**
 * Web Push nos testes: `useVapidKeys()` liga o push com um par de chaves
 * gerado na hora (nunca uma chave real) e desliga depois; `fakeBrowserSubscription()`
 * imita o `PushSubscription.toJSON()` de um navegador (endereço do FCM com
 * sufixo aleatório e chaves P-256 válidas). Nenhum teste fala com o serviço
 * de push: o envio vai pelo `fetch`, interceptado com `mockFetch()`.
 */

const KEYS = generateVAPIDKeys();

export const TEST_VAPID = Object.freeze({
  publicKey: KEYS.publicKey,
  privateKey: KEYS.privateKey,
  subject: 'mailto:testes@recjota.test',
});

export function useVapidKeys(): void {
  const previous: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const [name, value] of [
      ['VAPID_PUBLIC_KEY', TEST_VAPID.publicKey],
      ['VAPID_PRIVATE_KEY', TEST_VAPID.privateKey],
      ['VAPID_SUBJECT', TEST_VAPID.subject],
    ] as const) {
      previous[name] = process.env[name];
      process.env[name] = value;
    }
    resetEnvCache();
  });
  afterEach(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    resetEnvCache();
  });
}

export interface FakeSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  expirationTime: null;
}

export function fakeBrowserSubscription(
  host = 'https://fcm.googleapis.com/fcm/send/',
): FakeSubscription {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint: `${host}${randomBytes(12).toString('hex')}`,
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
    expirationTime: null,
  };
}

/**
 * Inscreve o aparelho como o botão faz: numa sessão do usuário (a inscrição
 * fica presa a ela e morre junto, PUSH-SESSAO). Devolve a sessão criada para
 * o teste poder vencê-la ou encerrá-la.
 */
export async function subscribeDevice(
  user: UserRow,
  device: FakeSubscription = fakeBrowserSubscription(),
  meta: { userAgent?: string | null; session?: { token: string; session: SessionRow } } = {},
): Promise<{ device: FakeSubscription; token: string; session: SessionRow }> {
  const session = meta.session ?? (await createSession(user.id, {}));
  await subscribeToPush(await contextFor(user), device, {
    sessionId: session.session.id,
    userAgent: meta.userAgent ?? null,
  });
  return { device, token: session.token, session: session.session };
}
