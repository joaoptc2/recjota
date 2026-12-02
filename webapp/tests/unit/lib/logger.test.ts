import { Writable } from 'node:stream';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import {
  buildLoggerOptions,
  isSensitiveEntry,
  isSensitiveKey,
  REDACTED,
  redactDeep,
  sanitizeString,
} from '@/server/lib/logger';

function captureLogger() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      }
      callback();
    },
  });
  const log = pino(buildLoggerOptions({ level: 'info' }), stream);
  return { log, lines };
}

describe('isSensitiveKey', () => {
  it('reconhece chaves de segredo em qualquer grafia', () => {
    for (const key of [
      'access_token',
      'accessToken',
      'refresh_token',
      'password',
      'password_confirmation',
      'token',
      'tokens',
      'Authorization',
      'cookie',
      'set-cookie',
      'client_secret',
      'IG_APP_SECRET',
    ]) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
    for (const key of ['user_id', 'caption', 'status', 'expires_at', 'key', 'settings_key']) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
  });

  it('cobre os nomes comuns de segredo de SMTP, APP_KEY, VAPID, APIs e push', () => {
    for (const key of [
      'pass',
      'SMTP_PASS',
      'passwd',
      'APP_KEY',
      'appKey',
      'VAPID_PRIVATE_KEY',
      'privateKey',
      'api_key',
      'apiKey',
      'GOOGLE_API_KEY',
      'secretKey',
      'credentials',
      'credential',
      'signature',
      'p256dh',
      'authCode',
      'authorization_code',
    ]) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
  });

  it('auth e code dependem do valor: texto secreto sai, objeto e código de erro ficam', () => {
    expect(isSensitiveEntry('auth', 'chave-de-push')).toBe(true);
    expect(isSensitiveEntry('auth', { user: 'smtp-user', pass: 'x' })).toBe(false);
    expect(isSensitiveEntry('code', 'AQBx'.repeat(20))).toBe(true);
    for (const code of ['23505', 'ECONNREFUSED', 'invalid_state_transition', 'forbidden']) {
      expect(isSensitiveEntry('code', code), code).toBe(false);
    }
    expect(isSensitiveEntry('code', 190)).toBe(false);
  });
});

describe('redactDeep', () => {
  it('mascara segredos em qualquer profundidade', () => {
    const input = {
      account: { username: 'loja', items: [{ access_token: 'IGQV123', expires_in: 60 }] },
      headers: { authorization: 'Bearer abc', 'content-type': 'application/json' },
      url: 'https://graph.instagram.com/v23.0/me?fields=id&access_token=IGQV123',
      raw: '{"access_token":"IGQV123","user_id":1}',
    };
    const output = redactDeep(input) as typeof input;
    const serialized = JSON.stringify(output);
    expect(serialized).not.toContain('IGQV123');
    expect(serialized).not.toContain('Bearer abc');
    expect(output.account.items[0]?.access_token).toBe(REDACTED);
    expect(output.account.items[0]?.expires_in).toBe(60);
    expect(output.headers['content-type']).toBe('application/json');
    expect(output.url).toBe(
      `https://graph.instagram.com/v23.0/me?fields=id&access_token=${REDACTED}`,
    );
    expect(input.account.items[0]?.access_token).toBe('IGQV123');
  });

  it('trata ciclos, Map, Headers e erros com causa', () => {
    const cyclic: Record<string, unknown> = { name: 'x' };
    cyclic.self = cyclic;
    expect((redactDeep(cyclic) as Record<string, unknown>).self).toBe('[Circular]');

    const map = new Map([['refresh_token', 'r1']]);
    expect(redactDeep(map)).toEqual({ refresh_token: REDACTED });

    const headers = new Headers({ Cookie: 'rj_session=abc' });
    expect(redactDeep(headers)).toEqual({ cookie: REDACTED });

    const error = new Error('falhou em https://x.test/?access_token=segredo', {
      cause: { token: 'segredo' },
    });
    const redacted = JSON.stringify(redactDeep(error));
    expect(redacted).not.toContain('segredo');
  });

  it('mascara o auth do nodemailer, a assinatura de push e o code do OAuth em objetos', () => {
    const output = redactDeep({
      transport: { host: 'smtp.x', auth: { user: 'contato', pass: 'SENHA-SMTP' } },
      subscription: { endpoint: 'https://push.x/abc', keys: { p256dh: 'P256', auth: 'AUTH' } },
      callback: { code: 'AQD'.repeat(40), state: 'abc' },
      env: { APP_KEY: 'chave', VAPID_PRIVATE_KEY: 'vapid', SMTP_PASS: 'smtp' },
      error: { code: '23505' },
    }) as Record<string, Record<string, unknown>>;
    const serialized = JSON.stringify(output);
    for (const secret of ['SENHA-SMTP', 'P256', '"AUTH"', 'AQDAQD', 'chave', 'vapid', '"smtp"']) {
      expect(serialized, secret).not.toContain(secret);
    }
    expect(output.transport?.auth).toEqual({ user: 'contato', pass: REDACTED });
    expect(output.callback?.state).toBe('abc');
    expect(output.error?.code).toBe('23505');
  });

  it('mascara tokens no caminho dos links do sistema e parâmetros com prefixo', () => {
    const url = 'https://app.x/redefinir-senha/TOKEN123?email=a%40b.c';
    expect(sanitizeString(url)).toBe(`https://app.x/redefinir-senha/${REDACTED}?email=a%40b.c`);
    expect(sanitizeString('Abra /convite/ABCDEF para entrar')).toBe(
      `Abra /convite/${REDACTED} para entrar`,
    );
    expect(sanitizeString('/aprovar/MAGIC1')).toBe(`/aprovar/${REDACTED}`);
    expect(sanitizeString('/aprovar/lote/MAGIC2')).toBe(`/aprovar/lote/${REDACTED}`);
    expect(sanitizeString('"url":"https://app.x/m/SIGNED.abc"')).toBe(
      `"url":"https://app.x/m/${REDACTED}"`,
    );
    expect(sanitizeString('/painel/clientes/01JABC')).toBe('/painel/clientes/01JABC');
    expect(
      sanitizeString('grant_type=fb_exchange_token&fb_exchange_token=EAAB&appsecret_proof=abc'),
    ).toBe(
      `grant_type=fb_exchange_token&fb_exchange_token=${REDACTED}&appsecret_proof=${REDACTED}`,
    );
    expect(sanitizeString('https://app.x/primeiro-acesso?chave=CHAVE-DE-INSTALACAO')).toBe(
      `https://app.x/primeiro-acesso?chave=${REDACTED}`,
    );
    expect(sanitizeString('{"id_token":"eyJ.x","code":"AQB-codigo"}')).toBe(
      `{"id_token":"${REDACTED}","code":"${REDACTED}"}`,
    );
    expect(sanitizeString('{"error":{"code":190,"message":"x"}}')).toBe(
      '{"error":{"code":190,"message":"x"}}',
    );
  });

  it('sanitiza strings com Bearer e campos de formulário', () => {
    expect(sanitizeString('Authorization: Bearer abc.def')).toBe(
      `Authorization: Bearer ${REDACTED}`,
    );
    expect(sanitizeString('client_secret=xyz&grant_type=ig')).toBe(
      `client_secret=${REDACTED}&grant_type=ig`,
    );
  });
});

describe('logger', () => {
  it('nunca escreve segredos no log', () => {
    const { log, lines } = captureLogger();
    log.info({ payload: { data: { access_token: 'IGQV-SEGREDO' } }, password: 'senha' }, 'chamada');
    log.error(new Error('token=IGQV-SEGREDO inválido'));
    log.child({ authorization: 'Bearer IGQV-SEGREDO' }).warn('filho');
    const output = JSON.stringify(lines);
    expect(lines).toHaveLength(3);
    expect(output).not.toContain('IGQV-SEGREDO');
    expect(output).not.toContain('senha');
    expect(lines[0]).toMatchObject({ level: 'info', msg: 'chamada', app: 'recjota' });
    expect(lines[1]).toMatchObject({ level: 'error', err: { type: 'Error' } });
  });
});
