import 'server-only';
import { createHash } from 'node:crypto';
import { getEnv } from '@/server/lib/env';
import { ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';

/**
 * Senha vazada (regra `uncompromised()` do `Password::defaults()` do
 * Laravel, AUTH-018 e AUTH-202): só em produção, consulta o Have I Been
 * Pwned por k-anonimato (vão só os 5 primeiros caracteres do SHA-1, com
 * `Add-Padding: true`). Qualquer ocorrência reprova; falha de rede ou
 * resposta inesperada conta como "não vazada" (a regra do framework também
 * falha aberta).
 */

export interface CompromisedPasswordChecker {
  isCompromised(password: string): Promise<boolean>;
}

export const PWNED_RANGE_URL = 'https://api.pwnedpasswords.com/range/';
const TIMEOUT_MS = 3000;

export const COMPROMISED_PASSWORD_MESSAGE =
  'Esta senha já apareceu em vazamentos de dados e não é segura. Escolha outra senha.';

export class PwnedPasswordsChecker implements CompromisedPasswordChecker {
  async isCompromised(password: string): Promise<boolean> {
    const digest = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
    const prefix = digest.slice(0, 5);
    const suffix = digest.slice(5);
    try {
      const response = await fetch(`${PWNED_RANGE_URL}${prefix}`, {
        headers: { 'Add-Padding': 'true', 'User-Agent': 'recjota-webapp' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        return false;
      }
      const body = await response.text();
      return body.split('\n').some((line) => {
        const [hashSuffix = '', count = '0'] = line.trim().split(':');
        return hashSuffix.toUpperCase() === suffix && Number(count) > 0;
      });
    } catch (error) {
      logger.warn(
        { err: error },
        'Não foi possível consultar senhas vazadas; a senha foi aceita sem essa checagem.',
      );
      return false;
    }
  }
}

let checker: CompromisedPasswordChecker | null = null;

/** Troca o verificador (testes). `null` volta ao padrão (Have I Been Pwned). */
export function setCompromisedPasswordChecker(next: CompromisedPasswordChecker | null): void {
  checker = next;
}

/** A política de senha exige a checagem? (Só em produção, como no Laravel.) */
export function isProductionPasswordPolicy(): boolean {
  return getEnv().NODE_ENV === 'production';
}

/** Lança `ValidationError` no campo se a senha estiver vazada (só em produção). */
export async function assertPasswordNotCompromised(
  password: string,
  field = 'password',
): Promise<void> {
  if (!isProductionPasswordPolicy()) {
    return;
  }
  checker ??= new PwnedPasswordsChecker();
  if (await checker.isCompromised(password)) {
    throw ValidationError.field(field, COMPROMISED_PASSWORD_MESSAGE);
  }
}
