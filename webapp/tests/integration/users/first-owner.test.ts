import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyPassword } from '@/server/auth/password';
import { clientIdsFor } from '@/server/authz/tenancy';
import { closeDb, getDb } from '@/server/db/client';
import { activityLog, users } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import { NotFoundError, ValidationError } from '@/server/lib/errors';
import { createFirstOwner } from '@/server/modules/users/actions/create-first-owner';
import { isFirstAccessAvailable } from '@/server/modules/users/queries';
import { RoleName, UserType } from '@/shared/enums';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';

const VALID = {
  name: ' Ana Souza ',
  email: 'Ana@Agencia.test',
  password: 'senha-longa-1',
  passwordConfirmation: 'senha-longa-1',
};

describe('primeiro proprietário', () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('com o banco vazio: cria owner da agência, verificado, que enxerga todos os clientes', async () => {
    expect(await isFirstAccessAvailable()).toBe(true);
    const result = await createFirstOwner(VALID);
    expect(result.redirectTo).toBe('/entrar');
    expect(result.message).toBe(
      'Instalação concluída. Entre com o e-mail e a senha que você acabou de criar.',
    );

    const [row] = await getDb().select().from(users).where(eq(users.id, result.user.id));
    expect(row).toMatchObject({
      name: 'Ana Souza',
      email: 'Ana@Agencia.test',
      type: UserType.Agency,
      role: RoleName.Owner,
      timezone: 'America/Sao_Paulo',
      locale: 'pt_BR',
      isActive: true,
    });
    expect(row?.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await verifyPassword(row?.password ?? '', VALID.password)).toBe(true);
    await createClient();
    expect(await clientIdsFor(result.user)).toBe('all');

    const [audit] = await getDb().select().from(activityLog);
    expect(audit).toMatchObject({ event: 'created', subjectId: result.user.id, causerId: null });

    // Fecha depois do primeiro usuário.
    expect(await isFirstAccessAvailable()).toBe(false);
    await expect(
      createFirstOwner({ ...VALID, email: 'outro@agencia.test' }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('existindo qualquer usuário (mesmo excluído), o fluxo responde 404', async () => {
    await createUser({ role: RoleName.Gestor, deletedAt: new Date() });
    expect(await isFirstAccessAvailable()).toBe(false);
    const error = await createFirstOwner(VALID).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as NotFoundError).status).toBe(404);
    expect(await getDb().select().from(users)).toHaveLength(1);
  });

  it('senha curta e confirmação diferente são recusadas sem gravar nada', async () => {
    const short = await createFirstOwner({
      ...VALID,
      password: 'curta',
      passwordConfirmation: 'curta',
    }).catch((e: unknown) => e);
    expect(short).toBeInstanceOf(ValidationError);
    expect((short as ValidationError).fieldErrors).toEqual({
      password: ['A senha do proprietário precisa de pelo menos 10 caracteres.'],
    });
    const mismatch = await createFirstOwner({
      ...VALID,
      passwordConfirmation: 'outra-coisa',
    }).catch((e: unknown) => e);
    expect((mismatch as ValidationError).fieldErrors).toEqual({
      password: ['A confirmação da senha não confere.'],
    });
    expect(await getDb().select().from(users)).toHaveLength(0);
  });

  it('dois envios simultâneos criam um proprietário só', async () => {
    const results = await Promise.allSettled([
      createFirstOwner(VALID),
      createFirstOwner({ ...VALID, email: 'b@agencia.test' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await getDb().select().from(users)).toHaveLength(1);
  });

  it('banco inacessível: o primeiro acesso fica fechado (falha fechada)', async () => {
    await closeDb();
    vi.stubEnv('DATABASE_URL', 'postgres://postgres@127.0.0.1:1/inexistente');
    resetEnvCache();
    expect(await isFirstAccessAvailable()).toBe(false);
    await closeDb();
    vi.unstubAllEnvs();
    resetEnvCache();
    expect(await isFirstAccessAvailable()).toBe(true);
  });
});
