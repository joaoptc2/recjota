import { Writable } from 'node:stream';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import {
  buildLoggerOptions,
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
    for (const key of ['user_id', 'caption', 'status', 'expires_at']) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
  });
});

describe('redactDeep', () => {
  it('mascara segredos em qualquer profundidade', () => {
    const input = {
      account: { username: 'loja', credentials: [{ access_token: 'IGQV123', expires_in: 60 }] },
      headers: { authorization: 'Bearer abc', 'content-type': 'application/json' },
      url: 'https://graph.instagram.com/v23.0/me?fields=id&access_token=IGQV123',
      raw: '{"access_token":"IGQV123","user_id":1}',
    };
    const output = redactDeep(input) as typeof input;
    const serialized = JSON.stringify(output);
    expect(serialized).not.toContain('IGQV123');
    expect(serialized).not.toContain('Bearer abc');
    expect(output.account.credentials[0]?.access_token).toBe(REDACTED);
    expect(output.account.credentials[0]?.expires_in).toBe(60);
    expect(output.headers['content-type']).toBe('application/json');
    expect(output.url).toBe(
      `https://graph.instagram.com/v23.0/me?fields=id&access_token=${REDACTED}`,
    );
    expect(input.account.credentials[0]?.access_token).toBe('IGQV123');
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
