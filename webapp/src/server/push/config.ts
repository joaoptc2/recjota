import 'server-only';
import { type Env, getEnv } from '@/server/lib/env';

/**
 * Configuração do Web Push (VAPID) a partir do `.env`. As chaves são
 * opcionais: sem elas (ou com uma delas inválida) o push fica desligado — o
 * sistema sobe normalmente, o botão "Avisos neste aparelho" diz que não está
 * disponível e o worker não manda nada; o e-mail continua sendo o canal
 * obrigatório. O motivo vai para o log no start (`pushConfigWarning`).
 *
 * Formato (o mesmo do `npx web-push generate-vapid-keys`): base64url sem
 * "=", chave pública de 65 bytes (ponto não comprimido, começa com 0x04) e
 * privada de 32 bytes.
 */

export type PushConfig =
  | { enabled: true; publicKey: string; privateKey: string; subject: string }
  | { enabled: false; reason: string };

const BASE64URL = /^[A-Za-z0-9_-]+$/;

function decodeKey(value: string): Buffer | null {
  if (!BASE64URL.test(value)) {
    return null;
  }
  return Buffer.from(value, 'base64url');
}

/**
 * O gerador do par na VPS, com a imagem do worker (que traz o `web-push`): o mesmo comando do
 * DEPLOY.md, seção 4 (o teste da documentação confere que é igual).
 */
export const VAPID_GENERATE_COMMAND =
  'docker compose run --rm --no-deps --entrypoint node -w /app/worker worker -e "console.log(require(\'web-push\').generateVAPIDKeys())"';

const HOW_TO = `Gere o par como no DEPLOY.md, seção 4 (na VPS: ${VAPID_GENERATE_COMMAND}; fora do Docker: npx web-push generate-vapid-keys) e coloque em VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY no .env (as duas juntas).`;

/** Lê e confere as chaves; nunca lança. */
export function pushConfigFrom(
  env: Pick<Env, 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'VAPID_SUBJECT'>,
): PushConfig {
  const publicKey = env.VAPID_PUBLIC_KEY.trim();
  const privateKey = env.VAPID_PRIVATE_KEY.trim();
  if (publicKey === '' && privateKey === '') {
    return {
      enabled: false,
      reason: `Web Push desligado: VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY estão vazias. ${HOW_TO}`,
    };
  }
  if (publicKey === '' || privateKey === '') {
    const missing = publicKey === '' ? 'VAPID_PUBLIC_KEY' : 'VAPID_PRIVATE_KEY';
    return { enabled: false, reason: `Web Push desligado: ${missing} está vazia. ${HOW_TO}` };
  }
  const publicBytes = decodeKey(publicKey);
  if (publicBytes === null || publicBytes.length !== 65 || publicBytes[0] !== 0x04) {
    return {
      enabled: false,
      reason: `Web Push desligado: VAPID_PUBLIC_KEY não é uma chave pública VAPID (base64url de 65 bytes). ${HOW_TO}`,
    };
  }
  const privateBytes = decodeKey(privateKey);
  if (privateBytes === null || privateBytes.length !== 32) {
    return {
      enabled: false,
      reason: `Web Push desligado: VAPID_PRIVATE_KEY não é uma chave privada VAPID (base64url de 32 bytes). ${HOW_TO}`,
    };
  }
  return { enabled: true, publicKey, privateKey, subject: env.VAPID_SUBJECT };
}

export function getPushConfig(): PushConfig {
  return pushConfigFrom(getEnv());
}

/** Chave pública para o navegador assinar (ou `null` com o push desligado). */
export function pushPublicKey(): string | null {
  const config = getPushConfig();
  return config.enabled ? config.publicKey : null;
}

/** Aviso do start (worker e web): o motivo de o push estar desligado, ou `null`. */
export function pushConfigWarning(env: Env): string | null {
  const config = pushConfigFrom(env);
  return config.enabled ? null : config.reason;
}
