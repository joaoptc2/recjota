import { describe, expect, it } from 'vitest';
import {
  hashPassword,
  isLegacyHash,
  needsRehash,
  PASSWORD_HASH_OPTIONS,
  verifyPassword,
} from '@/server/auth/password';
import {
  generateToken,
  hashToken,
  invitationExpiry,
  isInvitationUsable,
  isWellFormedToken,
} from '@/server/auth/tokens';
import { sha256Hex } from '@/server/lib/crypto';

describe('senha (argon2id)', () => {
  it('gera hash argon2id com os parâmetros atuais e confere', async () => {
    const hashed = await hashPassword('minha senha 1');
    expect(hashed).toMatch(
      new RegExp(`^\\$argon2id\\$v=19\\$m=${PASSWORD_HASH_OPTIONS.memoryCost},t=2,p=1\\$`),
    );
    expect(await verifyPassword(hashed, 'minha senha 1')).toBe(true);
    expect(await verifyPassword(hashed, 'minha senha 1 ')).toBe(false);
    expect(needsRehash(hashed)).toBe(false);
  });

  it('hash bcrypt do Laravel é reconhecido como legado e não confere; lixo não lança', async () => {
    const legacy = '$2y$12$abcdefghijklmnopqrstuuJ8zZfQ1m8n1x8Yx3V0i3a5b6c7d8e9f0';
    expect(isLegacyHash(legacy)).toBe(true);
    expect(needsRehash(legacy)).toBe(true);
    expect(await verifyPassword(legacy, 'qualquer')).toBe(false);
    expect(await verifyPassword('$argon2id$lixo', 'x')).toBe(false);
    expect(needsRehash('$argon2id$lixo')).toBe(true);
  });
});

describe('tokens de e-mail', () => {
  it('64 caracteres alfanuméricos, aleatórios, com hash SHA-256 em hex', () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).toMatch(/^[A-Za-z0-9]{64}$/);
    expect(a).not.toBe(b);
    expect(generateToken(60)).toHaveLength(60);
    expect(hashToken(a)).toBe(sha256Hex(a));
    expect(hashToken(a)).toHaveLength(64);
    expect(isWellFormedToken(a)).toBe(true);
    expect(isWellFormedToken('../etc')).toBe(false);
    expect(isWellFormedToken(undefined)).toBe(false);
  });

  it('convite utilizável = não aceito, não revogado e não vencido; vale 7 dias', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const expiresAt = invitationExpiry(now);
    expect(expiresAt.toISOString()).toBe('2026-12-08T00:00:00.000Z');
    const base = { acceptedAt: null, revokedAt: null, expiresAt };
    expect(isInvitationUsable(base, now)).toBe(true);
    expect(isInvitationUsable({ ...base, acceptedAt: now }, now)).toBe(false);
    expect(isInvitationUsable({ ...base, revokedAt: now }, now)).toBe(false);
    expect(isInvitationUsable(base, expiresAt)).toBe(false);
  });
});
