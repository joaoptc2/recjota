import 'server-only';
import { generateToken, hashToken, isWellFormedToken } from '@/server/auth/tokens';
import { getEnv } from '@/server/lib/env';
import type { PUBLIC_TOKEN_PREFIXES } from '@/shared/public-links';

/**
 * Link público por token (ESPEC-FASES-2-4, A.4), o lado do servidor que as três áreas usam
 * (galerias, comercial e cobrança): o token de 64 letras e números (`generateToken`) com o
 * SHA-256 que vai para o banco (`hashToken`), a conferência do formato antes de qualquer consulta
 * (`parsePublicToken`: lixo na URL não chega ao banco) e a URL absoluta a partir do `APP_URL`
 * (nunca do cabeçalho `Host`). A abertura contada com janela no Redis mora em `opens.ts`.
 */

export type PublicTokenPrefix = (typeof PUBLIC_TOKEN_PREFIXES)[number];

/** Token novo em claro (só existe no retorno, para o e-mail e a tela) e o hash que se grava. */
export function issuePublicToken(): { token: string; tokenHash: string } {
  const token = generateToken();
  return { token, tokenHash: hashToken(token) };
}

/**
 * O hash a procurar no banco para o token da URL, ou `null` quando ele nem tem cara de token
 * (`isWellFormedToken`: 16 a 128 letras e números). Malformado vira "não encontrado" sem
 * consultar nada.
 */
export function parsePublicToken(value: unknown): string | null {
  return isWellFormedToken(value) ? hashToken(value) : null;
}

/** URL pública absoluta de um token (`/galeria/<token>`, …), sempre a partir do `APP_URL`. */
export function publicLinkUrl(prefix: PublicTokenPrefix, token: string): string {
  return `${getEnv().APP_URL}${prefix}${encodeURIComponent(token)}`;
}
