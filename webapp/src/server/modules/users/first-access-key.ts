import 'server-only';
import { deriveKey, hmacSign, safeEqual } from '@/server/lib/crypto';
import { getEnv } from '@/server/lib/env';
import { ROUTES } from '@/shared/routes';

/**
 * Chave de instalação do `/primeiro-acesso` (docs/ARQUITETURA.md, seção 4.1).
 *
 * O serviço `migrate` do compose aplica as migrations na subida, antes do web, e o banco já
 * nasce pronto e exposto: sem uma chave, quem abrisse o site antes do operador (robôs que
 * acompanham os logs de Certificate Transparency fazem isso em minutos)
 * criaria o proprietário. A chave é um HMAC fixo derivado da APP_KEY:
 * estável entre reinícios e entre processos (web, worker, CLI), sem guardar
 * nada no banco, e inútil assim que existe qualquer usuário. O link com a
 * chave sai no stdout do serviço `migrate` (`docker compose logs migrate`) e no
 * `create-owner --link`.
 */

const FIRST_ACCESS_MESSAGE = 'recjota:first-access';

/** Chave de instalação (base64url, 43 caracteres). */
export function firstAccessKey(): string {
  return hmacSign(FIRST_ACCESS_MESSAGE, deriveKey('first-access'), 'base64url');
}

/** Confere a chave informada em tempo constante. Ausente ou vazia → `false`. */
export function isValidFirstAccessKey(given: string | undefined | null): boolean {
  return typeof given === 'string' && given !== '' && safeEqual(given, firstAccessKey());
}

/** Link completo do primeiro acesso, com a chave (para o log do start e o CLI). */
export function firstAccessUrl(): string {
  const url = new URL(ROUTES.firstAccess, getEnv().APP_URL);
  url.searchParams.set('chave', firstAccessKey());
  return url.toString();
}
