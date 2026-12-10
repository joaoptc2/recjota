import 'server-only';
import { DecryptionError, decryptSecret, encryptSecret } from '@/server/lib/crypto';

/**
 * Leitura e gravação dos tokens da conta social (`access_token`/`refresh_token`, cifrados
 * com AES-256-GCM pela `APP_KEY`, INSTAGRAM-007). O texto claro só existe na memória do
 * processo que chama a API: nunca vai para log, `publish_logs`, auditoria, payload de job,
 * resposta ao navegador ou URL.
 */

/** Token decifrado, ou `null` sem token ou com a cifra ilegível (chave trocada, linha adulterada). */
export function readSecretColumn(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  try {
    const plain = decryptSecret(value);
    return plain === '' ? null : plain;
  } catch (error) {
    if (error instanceof DecryptionError) {
      return null;
    }
    throw error;
  }
}

/** Valor a gravar na coluna (cifrado). */
export function secretColumn(plain: string): string {
  return encryptSecret(plain);
}
