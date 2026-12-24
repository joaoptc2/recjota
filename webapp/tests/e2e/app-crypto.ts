import { createCipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { E2E_APP_KEY } from './run-env';

/**
 * O mesmo `encryptSecret` da aplicação (AES-256-GCM, chave HKDF "recjota:encrypt"), com a
 * `APP_KEY` do e2e: os specs que gravam um token direto no banco (conta do Instagram, conexão
 * da nuvem) cifram com ele, como o servidor faria.
 */
export function encryptForApp(plain: string): string {
  const key = Buffer.from(
    hkdfSync('sha256', Buffer.from(E2E_APP_KEY, 'base64'), Buffer.alloc(0), 'recjota:encrypt', 32),
  );
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv, data, cipher.getAuthTag()]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.');
}

/**
 * O mesmo `otpHmac` da aplicação (HMAC-SHA256 em hex de "<ulid do desafio>:<código>", chave HKDF
 * "recjota:email-otp"), com a `APP_KEY` do e2e: o spec do aceite (tests/e2e/comercial-aceite.spec.ts)
 * troca o HMAC do desafio recém-criado pelo de um código conhecido (ESPEC-FASES-2-4, A.5), porque o
 * e-mail do e2e vai para o driver `log` e o código nunca é gravado.
 */
export function hmacOtpForApp(challengeUlid: string, code: string): string {
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(E2E_APP_KEY, 'base64'),
      Buffer.alloc(0),
      'recjota:email-otp',
      32,
    ),
  );
  return createHmac('sha256', key).update(`${challengeUlid}:${code}`).digest('hex');
}
