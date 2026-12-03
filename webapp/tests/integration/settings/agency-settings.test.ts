import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, settings } from '@/server/db/schema';
import { closeQueues, getRedis, whenRedisReady } from '@/server/jobs/queues';
import { resetEnvCache } from '@/server/lib/env';
import { ForbiddenError, ServiceUnavailableError, ValidationError } from '@/server/lib/errors';
import { saveAgencyBranding } from '@/server/modules/settings/actions/save-agency-branding';
import {
  AGENCY_SETTINGS_CACHE_TTL_SECONDS,
  agencySettingsCacheKey,
  assertKnownSettingKey,
  getAgencyBranding,
  writeAgencySetting,
} from '@/server/modules/settings/agency';
import { getAgencyBrandingForm } from '@/server/modules/settings/queries';
import { getShellBranding } from '@/server/modules/shell/queries';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';

const VALID = {
  agencyName: '  Agência Nova ',
  supportEmail: ' Suporte@Nova.test ',
  primaryColor: '#ab12cd',
};

async function rows() {
  return getDb()
    .select({ key: settings.key, value: settings.value, clientId: settings.clientId })
    .from(settings)
    .orderBy(settings.key);
}

describe('configurações da agência (branding)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('sem nada salvo vale o .env (CLIENTES-042, CLIENTES-217); o formulário abre com os valores efetivos', async () => {
    expect(await getAgencyBranding()).toEqual({
      name: 'Recjota',
      primaryColor: '#4F46E5',
      supportEmail: null,
    });
    const owner = await createUser({ role: RoleName.Owner });
    expect(await getAgencyBrandingForm(await contextFor(owner))).toEqual({
      agencyName: 'Recjota',
      supportEmail: '',
      primaryColor: '#4F46E5',
    });

    vi.stubEnv('AGENCY_SUPPORT_EMAIL', 'ajuda@env.test');
    resetEnvCache();
    try {
      expect((await getAgencyBranding()).supportEmail).toBe('ajuda@env.test');
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
  });

  it('owner salva: nome aparado, e-mail minúsculo, cor maiúscula, três linhas da agência como string JSON e sem auditoria', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    // Lê antes para o cache guardar o valor antigo: salvar tem de apagá-lo.
    expect((await getAgencyBranding()).name).toBe('Recjota');

    const result = await saveAgencyBranding(await contextFor(owner), VALID);
    expect(result.message).toBe(
      'Dados da agência salvos. O nome e a cor valem a partir da próxima página aberta.',
    );
    expect(result.data).toEqual({
      agencyName: 'Agência Nova',
      supportEmail: 'suporte@nova.test',
      primaryColor: '#AB12CD',
    });
    expect(await rows()).toEqual([
      { key: 'agency.name', value: 'Agência Nova', clientId: null },
      { key: 'agency.primary_color', value: '#AB12CD', clientId: null },
      { key: 'agency.support_email', value: 'suporte@nova.test', clientId: null },
    ]);
    // jsonb guarda uma string JSON (CLIENTES-279).
    const raw = await getDb().execute<{ type: string }>(
      "select jsonb_typeof(value) as type from settings where key = 'agency.name'",
    );
    expect(raw.rows[0]?.type).toBe('string');
    expect(await getDb().select().from(activityLog)).toHaveLength(0);

    // Próxima leitura (web e worker) já vê o novo valor.
    expect(await getAgencyBranding()).toEqual({
      name: 'Agência Nova',
      primaryColor: '#AB12CD',
      supportEmail: 'suporte@nova.test',
    });
    expect((await getShellBranding()).name).toBe('Agência Nova');

    // Salvar de novo faz upsert (uma linha por chave).
    await saveAgencyBranding(await contextFor(owner), { ...VALID, agencyName: 'Outra' });
    expect((await rows()).filter((row) => row.key === 'agency.name')).toEqual([
      { key: 'agency.name', value: 'Outra', clientId: null },
    ]);
    expect((await getAgencyBranding()).name).toBe('Outra');
  });

  it('a leitura guarda as linhas no Redis por 3600 s (settings:agency) e o cache vale sobre o banco até ser apagado', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await saveAgencyBranding(await contextFor(owner), VALID);
    await getAgencyBranding();
    const redis = getRedis();
    await whenRedisReady(redis);
    const key = agencySettingsCacheKey();
    expect(key).toMatch(/:settings:agency$/);
    expect(JSON.parse((await redis.get(key)) ?? 'null')).toMatchObject({
      'agency.name': 'Agência Nova',
    });
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(AGENCY_SETTINGS_CACHE_TTL_SECONDS - 10);
    expect(ttl).toBeLessThanOrEqual(AGENCY_SETTINGS_CACHE_TTL_SECONDS);

    // Gravação "por fora" (sem o caso de uso) não aparece enquanto o cache vale.
    await writeAgencySetting(getDb(), 'agency.name', 'Por Fora');
    expect((await getAgencyBranding()).name).toBe('Agência Nova');
    // Com transação (db), lê direto do banco.
    expect((await getAgencyBranding({ db: getDb() })).name).toBe('Por Fora');
  });

  describe('corrida entre leitura e gravação do cache', () => {
    type SentCommand = { name: string; args: unknown[] };
    const touchesCache = (command: SentCommand) =>
      command.args.some((arg) => String(arg) === agencySettingsCacheKey());

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('leitor que leu o banco antes da gravação e grava o cache depois dela não deixa o valor antigo valendo', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      const ctx = await contextFor(owner);
      await saveAgencyBranding(ctx, { ...VALID, agencyName: 'Antiga' });
      const redis = getRedis();
      await whenRedisReady(redis);
      const send = redis.sendCommand.bind(redis);
      let interleaved = false;
      // A primeira escrita do leitor no cache (depois de ler o banco) espera a
      // gravação inteira terminar: commit e limpeza do cache.
      vi.spyOn(redis, 'sendCommand').mockImplementation(((command: SentCommand) => {
        const write = ['set', 'eval', 'evalsha'].includes(command.name.toLowerCase());
        if (interleaved || !write || !touchesCache(command)) {
          return send(command as never);
        }
        interleaved = true;
        return saveAgencyBranding(ctx, { ...VALID, agencyName: 'Nova' }).then(() =>
          send(command as never),
        );
      }) as typeof redis.sendCommand);

      expect((await getAgencyBranding()).name).toBe('Antiga');
      expect(interleaved).toBe(true);
      vi.restoreAllMocks();
      expect((await getAgencyBranding()).name).toBe('Nova');
      expect((await getShellBranding()).name).toBe('Nova');
    });

    it('limpeza depois do commit perdida: quem leu o banco durante a transação não guarda o valor antigo', async () => {
      const owner = await createUser({ role: RoleName.Owner });
      const ctx = await contextFor(owner);
      await saveAgencyBranding(ctx, { ...VALID, agencyName: 'Antiga' });
      const redis = getRedis();
      await whenRedisReady(redis);
      const send = redis.sendCommand.bind(redis);
      let saving = false;
      let reading = false;
      let saveCommands = 0;
      let readDuringSave: string | null = null;
      vi.spyOn(redis, 'sendCommand').mockImplementation(((command: SentCommand) => {
        if (!saving || reading || !touchesCache(command)) {
          return send(command as never);
        }
        saveCommands += 1;
        if (saveCommands === 1) {
          // Dentro da transação, já com o cache apagado: um leitor lê o banco
          // (ainda o valor antigo, sem commit) e tenta guardar no cache.
          return Promise.resolve(send(command as never)).then(async (reply) => {
            reading = true;
            try {
              readDuringSave = (await getAgencyBranding()).name;
            } finally {
              reading = false;
            }
            return reply;
          });
        }
        // Depois do commit: o Redis não responde à segunda limpeza.
        return Promise.reject(new Error('Redis caiu depois do commit'));
      }) as typeof redis.sendCommand);

      saving = true;
      await saveAgencyBranding(ctx, { ...VALID, agencyName: 'Nova' });
      saving = false;
      expect(saveCommands).toBe(2);
      expect(readDuringSave).toBe('Antiga');
      vi.restoreAllMocks();
      expect((await getAgencyBranding()).name).toBe('Nova');
    });
  });

  it('com erro de validação nada é gravado; mensagens do Laravel e limites em pt-BR', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const error = await saveAgencyBranding(ctx, {
      agencyName: '',
      supportEmail: 'nao-e-email',
      primaryColor: 'roxo',
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors).toEqual({
      agencyName: ['Informe o nome da agência.'],
      supportEmail: ['O e-mail de suporte não parece válido.'],
      primaryColor: ['A cor precisa estar no formato #RRGGBB, por exemplo #4F46E5.'],
    });

    const empty = await saveAgencyBranding(ctx, {}).then(
      () => null,
      (e: unknown) => e as ValidationError,
    );
    expect(empty?.fieldErrors).toEqual({
      agencyName: ['Informe o nome da agência.'],
      supportEmail: ['Informe o e-mail de suporte.'],
      primaryColor: ['Escolha a cor primária.'],
    });

    const long = await saveAgencyBranding(ctx, {
      ...VALID,
      agencyName: 'x'.repeat(81),
      supportEmail: `${'a'.repeat(250)}@x.test`,
      primaryColor: '#abc',
    }).then(
      () => null,
      (e: unknown) => e as ValidationError,
    );
    expect(long?.fieldErrors).toEqual({
      agencyName: ['O nome da agência pode ter no máximo 80 caracteres. Abrevie e tente de novo.'],
      supportEmail: ['O e-mail pode ter no máximo 255 caracteres. Confira o endereço digitado.'],
      primaryColor: ['A cor precisa estar no formato #RRGGBB, por exemplo #4F46E5.'],
    });
    expect(await rows()).toEqual([]);
  });

  it('só owner e admin da agência salvam ou abrem o formulário (gestor, criador e cliente → 403)', async () => {
    const client = await createClient();
    const admin = await createUser({ role: RoleName.Admin });
    await saveAgencyBranding(await contextFor(admin), VALID);
    for (const role of [RoleName.Gestor, RoleName.Criador, RoleName.ClientAdmin]) {
      const user = await createUser({ role, clients: [client] });
      const ctx = await contextFor(user);
      await expect(saveAgencyBranding(ctx, VALID)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getAgencyBrandingForm(ctx)).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it('chave desconhecida lança "Configuração desconhecida" (CLIENTES-040)', async () => {
    expect(() => assertKnownSettingKey('agency.logo')).toThrow(
      'Configuração desconhecida: agency.logo',
    );
    await expect(writeAgencySetting(getDb(), 'agency.logo', 'x')).rejects.toThrow(
      'Configuração desconhecida: agency.logo',
    );
    expect(() => assertKnownSettingKey('agency.name')).not.toThrow();
  });
});

describe('configurações da agência com o Redis fora do ar', () => {
  beforeEach(async () => {
    await resetDb();
    await closeQueues();
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1');
    resetEnvCache();
  });

  afterEach(async () => {
    await closeQueues();
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it('a leitura cai direto no banco (a tela não espera o Redis); salvar desfaz e responde 503', async () => {
    await writeAgencySetting(getDb(), 'agency.name', 'Do Banco');
    const start = Date.now();
    expect((await getAgencyBranding()).name).toBe('Do Banco');
    expect(Date.now() - start).toBeLessThan(2_000);

    const owner = await createUser({ role: RoleName.Owner });
    const error = await saveAgencyBranding(await contextFor(owner), VALID).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    // Nada mudou: sem apagar o cache, a gravação é desfeita.
    expect(await rows()).toEqual([{ key: 'agency.name', value: 'Do Banco', clientId: null }]);
  });
});
