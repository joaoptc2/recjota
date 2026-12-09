import 'server-only';
import { generateRequestDetails } from 'web-push';
import { isAllowedPushEndpoint, isP256PublicKey, type PushMessage } from '@/shared/rules/push';
import type { PushConfig } from './config';

/**
 * Entrega de um Web Push: o pacote `web-push` monta a requisição (corpo
 * cifrado com aes128gcm e o cabeçalho VAPID assinado) e o envio vai pelo
 * `fetch` global — o mesmo que os testes interceptam com o `MockAgent` do
 * undici (nada de chamada real nos testes). O endereço é conferido de novo
 * contra a lista dos serviços de push antes do envio (SSRF; inscrições
 * importadas também passam por aqui).
 */

export interface StoredSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type PushDelivery =
  /** O serviço aceitou (201/202/200). */
  | { outcome: 'sent'; status: number }
  /**
   * A inscrição não existe mais (404/410) ou nunca serviria (endereço fora da
   * lista, chave que não é um ponto da curva P-256): apague.
   */
  | { outcome: 'gone'; status: number; reason?: 'endpoint' | 'keys' }
  /** Recusa ou falha de rede: fica para o próximo aviso. */
  | { outcome: 'failed'; status: number | null; detail: string };

/** `p256dh` na curva P-256 e `auth` de 16 bytes, como o navegador entrega. */
function hasUsableKeys(subscription: StoredSubscription): boolean {
  return (
    isP256PublicKey(subscription.p256dh) && /^[A-Za-z0-9_-]{22}={0,2}$/.test(subscription.auth)
  );
}

/** Tempo de vida no serviço de push: um aviso de aprovação perde o sentido em 1 dia. */
export const PUSH_TTL_SECONDS = 24 * 3600;
const REQUEST_TIMEOUT_MS = 10_000;

export async function deliverWebPush(
  subscription: StoredSubscription,
  message: PushMessage,
  config: Extract<PushConfig, { enabled: true }>,
): Promise<PushDelivery> {
  if (!isAllowedPushEndpoint(subscription.endpoint)) {
    return { outcome: 'gone', status: 0, reason: 'endpoint' };
  }
  let details: ReturnType<typeof generateRequestDetails>;
  try {
    details = generateRequestDetails(
      {
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      },
      JSON.stringify(message),
      {
        TTL: PUSH_TTL_SECONDS,
        urgency: 'normal',
        vapidDetails: {
          subject: config.subject,
          publicKey: config.publicKey,
          privateKey: config.privateKey,
        },
      },
    );
  } catch (error) {
    // Fora do try, a exceção derrubava o job inteiro e os outros aparelhos da pessoa ficavam sem
    // o aviso. Chave que não serve para cifrar ("Public key is not valid for specified curve",
    // `auth` do tamanho errado): a inscrição nunca vai receber nada e sai. Outra causa (a
    // configuração do servidor) não é culpa da inscrição: fica para o próximo aviso.
    if (!hasUsableKeys(subscription)) {
      return { outcome: 'gone', status: 0, reason: 'keys' };
    }
    return {
      outcome: 'failed',
      status: null,
      detail: error instanceof Error ? error.message.slice(0, 200) : 'erro ao cifrar',
    };
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(details.headers)) {
    // O fetch calcula o tamanho sozinho.
    if (name.toLowerCase() !== 'content-length') {
      headers.set(name, String(value));
    }
  }
  try {
    const response = await fetch(details.endpoint, {
      method: details.method,
      headers,
      body: details.body === null ? undefined : new Uint8Array(details.body),
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // O corpo não interessa (e pode ser grande): descarta.
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 404 || response.status === 410) {
      return { outcome: 'gone', status: response.status };
    }
    if (response.status >= 200 && response.status < 300) {
      return { outcome: 'sent', status: response.status };
    }
    return { outcome: 'failed', status: response.status, detail: `HTTP ${response.status}` };
  } catch (error) {
    return {
      outcome: 'failed',
      status: null,
      detail: error instanceof Error ? error.name : 'erro de rede',
    };
  }
}
