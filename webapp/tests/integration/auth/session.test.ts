import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createSession,
  deleteSessionByToken,
  deleteUserSessions,
  hashSessionToken,
  purgeExpiredSessions,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_TOUCH_INTERVAL_MS,
  validateSessionToken,
} from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { sessions, users } from '@/server/db/schema';
import { logout } from '@/server/modules/users/actions/logout';
import { RoleName } from '@/shared/enums';
import { resetDb } from '../../helpers/db';
import { createUser } from '../../helpers/factories';

const DAY = 24 * 60 * 60 * 1000;

describe('sessão', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('grava só o SHA-256 do token, com IP, navegador e validade de 30 dias', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const now = new Date('2026-12-01T12:00:00Z');
    const { token, session } = await createSession(
      user.id,
      { ip: '203.0.113.1', userAgent: 'Firefox' },
      { now },
    );
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(session.tokenHash).toBe(hashSessionToken(token));
    expect(session.expiresAt.getTime() - now.getTime()).toBe(SESSION_IDLE_TIMEOUT_MS);
    const [row] = await getDb().select().from(sessions).where(eq(sessions.id, session.id));
    expect(row?.tokenHash).not.toContain(token);
    expect(row).toMatchObject({ ip: '203.0.113.1', userAgent: 'Firefox' });
  });

  it('valida o token e devolve o usuário sem senha nem tokens', async () => {
    const user = await createUser({ role: RoleName.ClientViewer });
    const { token } = await createSession(user.id);
    const result = await validateSessionToken(token);
    expect(result.status).toBe('active');
    if (result.status !== 'active') return;
    expect(result.user).toMatchObject({ id: user.id, ulid: user.ulid, type: 'client' });
    expect(result.user).not.toHaveProperty('password');
    expect(result.user).not.toHaveProperty('rememberToken');
    expect(result.user).not.toHaveProperty('deletedAt');
    // Nem as colunas de 2FA (sem uso, como no Laravel; AUTH-019).
    expect(result.user).not.toHaveProperty('twoFactorSecret');
    expect(result.user).not.toHaveProperty('twoFactorRecoveryCodes');
    expect(JSON.stringify(result.user)).not.toContain(user.password);
  });

  it('token desconhecido, vazio ou absurdo não vale', async () => {
    expect((await validateSessionToken('nao-existe')).status).toBe('none');
    expect((await validateSessionToken('')).status).toBe('none');
    expect((await validateSessionToken(null)).status).toBe('none');
    expect((await validateSessionToken('x'.repeat(500))).status).toBe('none');
  });

  it('expira após 30 dias sem uso e a linha é apagada', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const start = new Date('2026-11-01T00:00:00Z');
    const { token, session } = await createSession(user.id, {}, { now: start });

    const almost = new Date(start.getTime() + SESSION_IDLE_TIMEOUT_MS - 1000);
    expect((await validateSessionToken(token, { now: almost })).status).toBe('active');

    // O uso de "almost" renovou a sessão: mais 30 dias a partir dali.
    const later = new Date(almost.getTime() + SESSION_IDLE_TIMEOUT_MS - 1000);
    expect((await validateSessionToken(token, { now: later })).status).toBe('active');

    const idle = new Date(later.getTime() + SESSION_IDLE_TIMEOUT_MS + 1000);
    expect((await validateSessionToken(token, { now: idle })).status).toBe('none');
    expect(await getDb().select().from(sessions).where(eq(sessions.id, session.id))).toHaveLength(
      0,
    );
  });

  it('renova no máximo a cada 15 minutos', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const start = new Date('2026-11-01T00:00:00Z');
    const { token } = await createSession(user.id, {}, { now: start });

    const soon = new Date(start.getTime() + SESSION_TOUCH_INTERVAL_MS - 1000);
    const first = await validateSessionToken(token, { now: soon });
    expect(first.status === 'active' && first.renewed).toBe(false);

    const after = new Date(start.getTime() + SESSION_TOUCH_INTERVAL_MS + 1000);
    const second = await validateSessionToken(token, { now: after });
    expect(second.status).toBe('active');
    if (second.status !== 'active') return;
    expect(second.renewed).toBe(true);
    expect(second.session.lastSeenAt.toISOString()).toBe(after.toISOString());
    expect(second.session.expiresAt.getTime()).toBe(after.getTime() + SESSION_IDLE_TIMEOUT_MS);
  });

  it('conta desativada com sessão aberta: a sessão cai e o status é "deactivated"', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const { token } = await createSession(user.id);
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, user.id));
    expect((await validateSessionToken(token)).status).toBe('deactivated');
    expect(await getDb().select().from(sessions)).toHaveLength(0);
    expect((await validateSessionToken(token)).status).toBe('none');
  });

  it('usuário excluído (soft delete) perde a sessão', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const { token } = await createSession(user.id);
    await getDb().update(users).set({ deletedAt: new Date() }).where(eq(users.id, user.id));
    expect((await validateSessionToken(token)).status).toBe('none');
    expect(await getDb().select().from(sessions)).toHaveLength(0);
  });

  it('sair apaga só a sessão atual', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const current = await createSession(user.id);
    const other = await createSession(user.id);
    expect(await logout(current.token)).toEqual({ redirectTo: '/entrar' });
    expect((await validateSessionToken(current.token)).status).toBe('none');
    expect((await validateSessionToken(other.token)).status).toBe('active');
    await expect(logout(null)).resolves.toEqual({ redirectTo: '/entrar' });
    await deleteSessionByToken('inexistente');
  });

  it('apaga as sessões do usuário (menos a indicada) e expurga as vencidas', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const otherUser = await createUser({ role: RoleName.Gestor });
    const keep = await createSession(user.id);
    await createSession(user.id);
    await createSession(otherUser.id);
    expect(await deleteUserSessions(user.id, { exceptSessionId: keep.session.id })).toBe(1);
    expect((await validateSessionToken(keep.token)).status).toBe('active');

    const old = new Date(Date.now() - 40 * DAY);
    await createSession(otherUser.id, {}, { now: old });
    expect(await purgeExpiredSessions()).toBe(1);
    expect(await getDb().select().from(sessions)).toHaveLength(2);
  });
});
