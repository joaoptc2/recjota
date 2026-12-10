import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDb, getDb } from '@/server/db/client';
import { clients, settings } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import { getAgencyBranding, invalidateAgencySettingsCache } from '@/server/modules/settings/agency';
import { getPortalClient, getShellBranding } from '@/server/modules/shell/queries';
import { RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';

describe('leituras das cascas (layouts)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('branding: o salvo em Configurações vale sobre o .env', async () => {
    expect((await getShellBranding()).name).toBe('Recjota');
    await getDb()
      .insert(settings)
      .values([
        { key: 'agency.name', value: 'Agência Nova', clientId: null },
        { key: 'agency.support_email', value: 'ajuda@agencia.test', clientId: null },
      ]);
    // Gravação direta no banco: apaga o cache como o caso de uso faz ao salvar.
    await invalidateAgencySettingsCache();
    expect(await getShellBranding()).toMatchObject({
      name: 'Agência Nova',
      supportEmail: 'ajuda@agencia.test',
    });
  });

  it('branding com o banco fora do ar e o cache vazio: as telas seguem com o .env, como o middleware do Laravel; a leitura sem reserva (Configurações, e-mail no worker) falha (CLIENTES-044)', async () => {
    await getDb()
      .insert(settings)
      .values([{ key: 'agency.name', value: 'Agência Nova', clientId: null }]);
    await invalidateAgencySettingsCache();
    vi.stubEnv('DATABASE_URL', 'postgres://postgres@127.0.0.1:1/nao_existe');
    resetEnvCache();
    await closeDb();
    try {
      expect(await getShellBranding()).toMatchObject({ name: 'Recjota', primaryColor: '#4F46E5' });
      await expect(getAgencyBranding()).rejects.toThrow();
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
      await closeDb();
    }
    expect((await getShellBranding()).name).toBe('Agência Nova');
  });

  it('portal: primeiro cliente vinculado, com a cor dele (ou a da agência) e a inicial', async () => {
    const acme = await createClient({ name: 'Acme Café', brandColors: { primary: '#B45309' } });
    const bonsai = await createClient({ name: 'Bonsai Studio', brandColors: null });
    const user = await createUser({
      role: RoleName.ClientAdmin,
      clients: [{ client: acme }, { client: bonsai }],
    });
    expect(await getPortalClient(user.id)).toEqual({
      ulid: acme.ulid,
      name: 'Acme Café',
      primaryColor: '#B45309',
      initial: 'A',
      logoUrl: null,
    });

    // Cliente arquivado sai da conta; o seguinte não tem cor → a da agência.
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, acme.id));
    expect(await getPortalClient(user.id)).toMatchObject({
      name: 'Bonsai Studio',
      primaryColor: '#4F46E5',
      initial: 'B',
    });
  });

  it('portal: usuário sem cliente vinculado não tem cliente (cabeçalho "Seu perfil")', async () => {
    const user = await createUser({ role: RoleName.ClientViewer });
    expect(await getPortalClient(user.id)).toBeNull();
  });
});
