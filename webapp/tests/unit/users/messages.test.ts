import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@/server/modules/users/rules';

/** Textos do módulo de usuários que dependem de número (LoginRequest do Laravel). */
describe('mensagens do login', () => {
  it('bloqueio do login: segundo no singular só com 1 (AUTH-109)', () => {
    expect(MESSAGES.tooManyLoginAttempts(1)).toBe(
      'Muitas tentativas. Tente novamente em 1 segundo.',
    );
    expect(MESSAGES.tooManyLoginAttempts(2)).toBe(
      'Muitas tentativas. Tente novamente em 2 segundos.',
    );
    expect(MESSAGES.tooManyLoginAttempts(60)).toBe(
      'Muitas tentativas. Tente novamente em 60 segundos.',
    );
  });
});
