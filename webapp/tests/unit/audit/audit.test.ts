import { describe, expect, it } from 'vitest';
import { AUDITABLE_ATTRIBUTES, auditableValues, auditProperties } from '@/server/audit';

describe('auditoria: só colunas auditáveis, só o que mudou', () => {
  const before = {
    id: 1,
    name: 'Ana',
    email: 'ana@x.test',
    password: 'hash-antigo',
    rememberToken: 'abc',
    isActive: true,
    timezone: 'America/Sao_Paulo',
    lastLoginAt: new Date('2026-01-01T00:00:00Z'),
  };

  it('created grava os atributos auditáveis presentes, em snake_case', () => {
    expect(auditProperties('User', 'created', null, before)).toEqual({
      attributes: {
        name: 'Ana',
        email: 'ana@x.test',
        is_active: true,
        timezone: 'America/Sao_Paulo',
      },
    });
  });

  it('updated grava só as colunas auditáveis que mudaram (antes e depois)', () => {
    const after = { ...before, isActive: false, password: 'hash-novo', lastLoginAt: new Date() };
    expect(auditProperties('User', 'updated', before, after)).toEqual({
      attributes: { is_active: false },
      old: { is_active: true },
    });
  });

  it('mudança só em coluna não auditável (senha, last_login_at) não grava nada', () => {
    const after = { ...before, password: 'outro', rememberToken: 'xyz', lastLoginAt: new Date() };
    expect(auditProperties('User', 'updated', before, after)).toBeNull();
  });

  it('deleted grava os valores antigos; datas viram ISO', () => {
    const post = { status: 'draft', scheduledAt: new Date('2026-12-10T12:00:00Z'), caption: 'Oi' };
    expect(auditProperties('Post', 'deleted', post, null)).toEqual({
      old: { status: 'draft', scheduled_at: '2026-12-10T12:00:00.000Z', caption: 'Oi' },
    });
  });

  it('nenhuma lista auditável tem senha ou token', () => {
    for (const columns of Object.values(AUDITABLE_ATTRIBUTES)) {
      for (const column of columns) {
        expect(column).not.toMatch(/password|remember|secret|access_token|refresh_token/);
      }
    }
    expect(auditableValues('SocialAccount', { accessToken: 'x', username: 'u' })).toEqual({
      username: 'u',
    });
  });
});
