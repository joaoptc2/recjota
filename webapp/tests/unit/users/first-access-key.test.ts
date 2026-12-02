import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCache } from '@/server/lib/env';
import {
  firstAccessKey,
  firstAccessUrl,
  isValidFirstAccessKey,
} from '@/server/modules/users/first-access-key';

const OTHER_APP_KEY = Buffer.alloc(32, 7).toString('base64');

describe('chave de instalação do primeiro acesso', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it('é determinística para a mesma APP_KEY e muda com outra', () => {
    const key = firstAccessKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(firstAccessKey()).toBe(key);

    vi.stubEnv('APP_KEY', OTHER_APP_KEY);
    resetEnvCache();
    const other = firstAccessKey();
    expect(other).not.toBe(key);
    expect(isValidFirstAccessKey(key)).toBe(false);
    expect(isValidFirstAccessKey(other)).toBe(true);
  });

  it('confere só a chave exata; ausente, vazia ou alterada é inválida', () => {
    const key = firstAccessKey();
    expect(isValidFirstAccessKey(key)).toBe(true);
    expect(isValidFirstAccessKey(undefined)).toBe(false);
    expect(isValidFirstAccessKey(null)).toBe(false);
    expect(isValidFirstAccessKey('')).toBe(false);
    expect(isValidFirstAccessKey(`${key}x`)).toBe(false);
    expect(isValidFirstAccessKey(key.slice(0, -1))).toBe(false);
    expect(isValidFirstAccessKey(key.toUpperCase())).toBe(false);
  });

  it('o link usa APP_URL e leva a chave em ?chave=', () => {
    const url = new URL(firstAccessUrl());
    expect(url.origin).toBe('http://localhost:3000');
    expect(url.pathname).toBe('/primeiro-acesso');
    expect(url.searchParams.get('chave')).toBe(firstAccessKey());
  });
});
