import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertPasswordNotCompromised,
  COMPROMISED_PASSWORD_MESSAGE,
  PwnedPasswordsChecker,
  setCompromisedPasswordChecker,
} from '@/server/auth/pwned-passwords';
import { resetEnvCache } from '@/server/lib/env';
import { ValidationError } from '@/server/lib/errors';
import { type FetchMock, mockFetch } from '../../helpers/http';

function sha1(value: string) {
  return createHash('sha1').update(value).digest('hex').toUpperCase();
}

describe('senha vazada (Have I Been Pwned, k-anonimato)', () => {
  let http: FetchMock;

  beforeEach(() => {
    http = mockFetch();
  });

  afterEach(async () => {
    await http.restore();
    setCompromisedPasswordChecker(null);
  });

  it('envia só o prefixo de 5 caracteres, com Add-Padding, e reprova quando o sufixo aparece', async () => {
    const digest = sha1('password123');
    http
      .on('GET', `https://api.pwnedpasswords.com/range/${digest.slice(0, 5)}`)
      .reply(`0000000000000000000000000000000000A:0\r\n${digest.slice(5)}:12345\r\n`);
    expect(await new PwnedPasswordsChecker().isCompromised('password123')).toBe(true);
    expect(http.lastCall()?.path).not.toContain(digest.slice(5));
    // Preenchimento pedido (k-anonimato com respostas de tamanho parecido, AUTH-202).
    const headers = Object.fromEntries(
      Object.entries(http.lastCall()?.headers ?? {}).map(([name, value]) => [
        name.toLowerCase(),
        String(value),
      ]),
    );
    expect(headers['add-padding']).toBe('true');
  });

  it('ignora o preenchimento (contagem 0) e falha aberta em erro de rede', async () => {
    const digest = sha1('senha-unica-xyz-1');
    http
      .on('GET', `https://api.pwnedpasswords.com/range/${digest.slice(0, 5)}`)
      .reply(`${digest.slice(5)}:0\r\n`);
    expect(await new PwnedPasswordsChecker().isCompromised('senha-unica-xyz-1')).toBe(false);
    http
      .on('GET', `https://api.pwnedpasswords.com/range/${digest.slice(0, 5)}`)
      .replyWithError(new Error('offline'));
    expect(await new PwnedPasswordsChecker().isCompromised('senha-unica-xyz-1')).toBe(false);
  });

  it('só checa em produção; vazada vira erro no campo', async () => {
    setCompromisedPasswordChecker({ isCompromised: async () => true });
    await expect(assertPasswordNotCompromised('qualquer')).resolves.toBeUndefined();

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('APP_KEY', 'cHJvZC1rZXktcmVjam90YS10ZXN0LTMyLWJ5dGVzLTE=');
    // memory (padrão dos testes) é recusado em produção.
    vi.stubEnv('MAIL_DRIVER', 'log');
    resetEnvCache();
    const error = await assertPasswordNotCompromised('qualquer').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors).toEqual({
      password: [COMPROMISED_PASSWORD_MESSAGE],
    });
  });
});
