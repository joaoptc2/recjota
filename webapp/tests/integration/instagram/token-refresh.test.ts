import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, notifications, socialAccounts } from '@/server/db/schema';
import { getInstagramClient } from '@/server/integrations/instagram';
import { schedulers } from '@/server/jobs/schedulers';
import { decryptSecret, encryptSecret } from '@/server/lib/crypto';
import { resetEnvCache } from '@/server/lib/env';
import {
  eligibleAccountsForRefresh,
  refreshInstagramTokens,
  refreshSocialAccountToken,
} from '@/server/modules/instagram/token-refresh';
import { RoleName } from '@/shared/enums';
import { isTokenRefreshEligible } from '@/shared/rules/integrations';
import { processors } from '@/worker/processors';
import { dumpRedis, resetDb } from '../../helpers/db';
import { createClient, createSocialAccount, createUser } from '../../helpers/factories';
import { type FetchMock, fixture, mockFetch } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';
import { mailsTo, useInlineMail } from '../../helpers/mail';

// tests/Feature/Integrations/RefreshSocialTokensCommandTest.php (INSTAGRAM-046 a
// INSTAGRAM-052, INSTAGRAM-159, INSTAGRAM-188, INSTAGRAM-279 a INSTAGRAM-287, INSTAGRAM-365,
// INSTAGRAM-384) com Postgres e Redis reais e o fetch interceptado.

const REFRESH = 'https://graph.instagram.com/v23.0/refresh_access_token';
const NOW = new Date('2026-12-10T03:00:00Z');
const DAY = 86_400_000;
const days = (n: number) => new Date(NOW.getTime() + n * DAY);
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const NEW_TOKEN = (fixture('instagram/refresh_access_token.json') as { access_token: string })
  .access_token;

let http: FetchMock;
let log: ReturnType<typeof captureLogger>;

beforeEach(async () => {
  await resetDb();
  vi.stubEnv('IG_APP_SECRET', 'segredo-renovacao');
  resetEnvCache();
  http = mockFetch();
  log = captureLogger();
});

afterEach(async () => {
  await http.restore();
});

function run(options: { days?: number; minAgeHours?: number } = {}) {
  return refreshInstagramTokens({
    now: NOW,
    logger: log.logger,
    api: getInstagramClient({ logger: log.logger, now: () => NOW }),
    ...options,
  });
}

function eligible(clientId: number, token = 'IGAAtokenElegivel00001') {
  return createSocialAccount({
    clientId,
    accessToken: token,
    tokenExpiresAt: days(4),
    tokenRefreshedAt: days(-2),
    username: `elegivel_${clientId}`,
  });
}

async function account(id: number) {
  const [row] = await getDb().select().from(socialAccounts).where(eq(socialAccounts.id, id));
  return row;
}

describe('quem é renovado', () => {
  useInlineMail();

  it('renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso', async () => {
    const client = await createClient();
    const target = await eligible(client.id, 'IGAAtokenAntigoAlvo0001');
    await createSocialAccount({
      clientId: client.id,
      tokenExpiresAt: days(60),
      tokenRefreshedAt: days(-20),
    });
    await createSocialAccount({
      clientId: client.id,
      tokenExpiresAt: days(4),
      tokenRefreshedAt: hours(-2),
    });
    await createSocialAccount({
      clientId: client.id,
      state: 'expired',
      tokenRefreshedAt: days(-3),
    });
    await createSocialAccount({
      clientId: client.id,
      platform: 'facebook',
      tokenExpiresAt: days(2),
      tokenRefreshedAt: days(-3),
    });
    await createSocialAccount({
      clientId: client.id,
      tokenExpiresAt: days(2),
      tokenRefreshedAt: days(-3),
      deletedAt: days(-1),
    });
    // Já vencida pela data, mas conectada: entra (expiringWithin inclui as vencidas).
    const overdue = await createSocialAccount({
      clientId: client.id,
      accessToken: 'IGAAtokenVencidoPelaData1',
      tokenExpiresAt: days(-1),
      tokenRefreshedAt: days(-61),
    });

    http
      .on('GET', REFRESH, {
        query: { grant_type: 'ig_refresh_token', access_token: 'IGAAtokenVencidoPelaData1' },
      })
      .replyFixture('instagram/refresh_access_token.json');
    http
      .on('GET', REFRESH, {
        query: { grant_type: 'ig_refresh_token', access_token: 'IGAAtokenAntigoAlvo0001' },
      })
      .replyFixture('instagram/refresh_access_token.json');

    const result = await run();
    http.assertDone();
    expect(result.summary).toBe('2 renovado(s), 0 expirado(s), 0 adiado(s).');
    expect(result.lines[0]).toBe(`@${overdue.username} (${client.name}): renovado`);

    const renewed = await account(target.id);
    expect(decryptSecret(renewed?.accessToken as string)).toBe(NEW_TOKEN);
    expect(renewed?.tokenExpiresAt?.getTime()).toBe(NOW.getTime() + 5_184_000_000);
    expect(renewed?.tokenRefreshedAt?.getTime()).toBe(NOW.getTime());
    expect(renewed?.connectionStatus).toBe('connected');
    expect(await getDb().select().from(notifications)).toHaveLength(0);

    const [audit] = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.subjectId, target.id), eq(activityLog.event, 'updated')));
    expect(audit?.causerId).toBeNull();
    const attributes = (audit?.properties as { attributes?: object } | undefined)?.attributes ?? {};
    expect(Object.keys(attributes)).toEqual(['token_expires_at']);
    expect(log.text()).not.toContain(NEW_TOKEN);
    expect(log.text()).not.toContain('IGAAtokenAntigoAlvo0001');
    expect(log.withMessage('Instagram: token renovado')).toHaveLength(2);
    expect(JSON.stringify(await getDb().select().from(activityLog))).not.toContain(NEW_TOKEN);
    const redis = await dumpRedis();
    expect(redis).not.toContain(NEW_TOKEN);
    expect(redis).not.toContain('IGAAtokenAntigoAlvo0001');
  });

  it('a consulta das elegíveis e a regra pura (isTokenRefreshEligible) escolhem as mesmas contas', async () => {
    const client = await createClient();
    const seeds = [
      { tokenExpiresAt: days(4), tokenRefreshedAt: days(-2) },
      { tokenExpiresAt: days(10), tokenRefreshedAt: hours(-24) },
      { tokenExpiresAt: days(-5), tokenRefreshedAt: days(-70) },
      { tokenExpiresAt: new Date(days(10).getTime() + 1), tokenRefreshedAt: days(-3) },
      { tokenExpiresAt: days(3), tokenRefreshedAt: hours(-23) },
      { tokenExpiresAt: days(3), tokenRefreshedAt: null, updatedAt: days(-2) },
      { tokenExpiresAt: days(3), tokenRefreshedAt: null, updatedAt: hours(-2) },
      { tokenExpiresAt: null, tokenRefreshedAt: days(-3) },
      { tokenExpiresAt: days(3), tokenRefreshedAt: days(-3), connectionStatus: 'expired' as const },
      { tokenExpiresAt: days(3), tokenRefreshedAt: days(-3), platform: 'tiktok' as const },
      { tokenExpiresAt: days(3), tokenRefreshedAt: days(-3), deletedAt: days(-1) },
    ];
    const created = [];
    for (const seed of seeds) {
      created.push(await createSocialAccount({ clientId: client.id, ...seed }));
    }
    const rows = await getDb().select().from(socialAccounts);
    const byRule = rows
      .filter((row) => isTokenRefreshEligible(row, NOW))
      .map((row) => row.id)
      .sort((a, b) => a - b);
    const byQuery = (await eligibleAccountsForRefresh(NOW))
      .map((row) => row.id)
      .sort((a, b) => a - b);
    expect(byQuery).toEqual(byRule);
    expect(byQuery).toEqual([created[0]?.id, created[1]?.id, created[2]?.id, created[5]?.id]);
  });

  it('conta antiga sem token_refreshed_at usa updated_at como idade', async () => {
    const client = await createClient();
    const old = await createSocialAccount({
      clientId: client.id,
      tokenExpiresAt: days(5),
      tokenRefreshedAt: null,
      updatedAt: days(-3),
    });
    await createSocialAccount({
      clientId: client.id,
      tokenExpiresAt: days(5),
      tokenRefreshedAt: null,
      updatedAt: hours(-1),
    });
    const found = await eligibleAccountsForRefresh(NOW);
    expect(found.map((row) => row.id)).toEqual([old.id]);
  });
});

describe('falhas', () => {
  useInlineMail();

  it('erro 190 marca expirada, grava o motivo, mantém o token e avisa só os gestores do cliente', async () => {
    const client = await createClient({ name: 'Doceria Lua' });
    const other = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
    const otherGestor = await createUser({ role: RoleName.Gestor, clients: [{ id: other.id }] });
    const creator = await createUser({ role: RoleName.Criador, clients: [{ id: client.id }] });
    const target = await eligible(client.id, 'IGAAtokenRevogado000001');
    http.on('GET', REFRESH).replyFixture('instagram/error_190.json', { status: 400 });

    const result = await run();
    expect(result.summary).toBe('0 renovado(s), 1 expirado(s), 0 adiado(s).');
    const row = await account(target.id);
    expect(row?.connectionStatus).toBe('expired');
    expect(row?.lastError).toContain('Reconectar');
    expect(decryptSecret(row?.accessToken as string)).toBe('IGAAtokenRevogado000001');

    const rows = await getDb().select().from(notifications);
    expect(rows.map((n) => n.notifiableId)).toEqual([gestor.id]);
    expect(rows[0]?.data).toMatchObject({ tipo: 'conta_social_expirada', cliente: 'Doceria Lua' });
    const [mail] = mailsTo(gestor.email);
    expect(mail?.subject).toBe('Reconecte o Instagram de Doceria Lua');
    expect(mail?.html).toContain('Reconectar agora');
    expect(mail?.text).toContain(`/painel/clientes/${client.ulid}`);
    expect(JSON.stringify(mail)).not.toContain('IGAAtokenRevogado000001');
    expect(mailsTo(otherGestor.email)).toHaveLength(0);
    expect(mailsTo(creator.email)).toHaveLength(0);
    expect(
      log.withMessage('Instagram: token não pôde ser renovado; conta marcada como expirada'),
    ).toHaveLength(1);
    // A marcação é auditada (updated de connection_status, sem causador e sem o motivo/token).
    const [audit] = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.subjectId, target.id), eq(activityLog.event, 'updated')));
    expect(audit?.causerId).toBeNull();
    expect(audit?.properties).toMatchObject({
      attributes: { connection_status: 'expired' },
      old: { connection_status: 'connected' },
    });
    expect(JSON.stringify(audit)).not.toContain('IGAAtokenRevogado000001');

    // No dia seguinte a conta expirada não é elegível: o aviso sai uma vez só.
    const nextDay = await refreshInstagramTokens({ now: days(1), logger: log.logger });
    expect(nextDay.summary).toBe('0 renovado(s), 0 expirado(s), 0 adiado(s).');
    expect(await getDb().select().from(notifications)).toHaveLength(1);
  });

  it('sem gestor no cliente o aviso vai para owner/admin (gestor de outro cliente não recebe)', async () => {
    const client = await createClient();
    const other = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });
    const otherGestor = await createUser({ role: RoleName.Gestor, clients: [{ id: other.id }] });
    await eligible(client.id);
    http.on('GET', REFRESH).replyFixture('instagram/error_10_permission.json', { status: 403 });
    expect((await run()).expired).toBe(1);
    expect(mailsTo(owner.email)).toHaveLength(1);
    expect(mailsTo(admin.email)).toHaveLength(1);
    expect(mailsTo(otherGestor.email)).toHaveLength(0);
  });

  it('cliente arquivado não quebra a renovação: conta marcada e owner avisado', async () => {
    const client = await createClient({ name: 'Cliente Arquivado Renovação', deletedAt: days(-1) });
    const owner = await createUser({ role: RoleName.Owner });
    const target = await eligible(client.id);
    http.on('GET', REFRESH).replyFixture('instagram/error_190.json', { status: 400 });
    const result = await run();
    expect(result.expired).toBe(1);
    // Como o `with('client')` do Laravel (soft delete): o arquivado não dá nome à linha.
    expect(result.lines).toEqual([`@elegivel_${client.id} (cliente): expirado`]);
    expect((await account(target.id))?.connectionStatus).toBe('expired');
    expect(mailsTo(owner.email)).toHaveLength(1);
  });

  it('error_user_msg com NUL e controles de direção é gravado limpo e a passada continua para a conta seguinte', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
    // A primeira vence antes: é processada primeiro (ordem por token_expires_at).
    const first = await createSocialAccount({
      clientId: client.id,
      accessToken: 'IGAAtokenComErroNul0001',
      tokenExpiresAt: days(2),
      tokenRefreshedAt: days(-2),
      username: 'primeira_nul',
    });
    const second = await createSocialAccount({
      clientId: client.id,
      accessToken: 'IGAAtokenDaSeguinte0001',
      tokenExpiresAt: days(5),
      tokenRefreshedAt: days(-2),
      username: 'seguinte_ok',
    });
    http.on('GET', REFRESH, { query: { access_token: 'IGAAtokenComErroNul0001' } }).replyJson(
      {
        error: {
          message: 'Invalid\u0000 parameter\u202e',
          code: 100,
          error_user_msg: 'Par\u0000âmetro\u202e inválido\u2066',
        },
      },
      { status: 400 },
    );
    http
      .on('GET', REFRESH, { query: { access_token: 'IGAAtokenDaSeguinte0001' } })
      .replyFixture('instagram/refresh_access_token.json');
    const result = await run();
    expect(result.summary).toBe('1 renovado(s), 1 expirado(s), 0 adiado(s).');
    const expected =
      'O Instagram recusou os dados enviados (Parâmetro inválido). Revise a mídia e a legenda.';
    const marked = await account(first.id);
    expect(marked?.connectionStatus).toBe('expired');
    expect(marked?.lastError).toBe(expected);
    const [notice] = await getDb().select().from(notifications);
    expect(JSON.stringify(notice?.data)).toContain('Parâmetro inválido');
    expect(JSON.stringify(notice?.data)).not.toMatch(/\\u0000|[\u202e\u2066]/);
    expect(mailsTo(gestor.email)).toHaveLength(1);
    expect(decryptSecret((await account(second.id))?.accessToken as string)).toBe(NEW_TOKEN);
  });

  it('erro transitório (código 4) adia sem mudar a conta nem avisar; 5xx (código 2) também', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
    const first = await eligible(client.id, 'IGAAtokenTransitorio001');
    http.on('GET', REFRESH).replyFixture('instagram/error_4.json', { status: 400 });
    expect((await run()).summary).toBe('0 renovado(s), 0 expirado(s), 1 adiado(s).');
    http
      .on('GET', REFRESH)
      .replyJson({ error: { message: 'unavailable', code: 2 } }, { status: 503 });
    expect((await run()).deferred).toBe(1);
    expect((await account(first.id))?.connectionStatus).toBe('connected');
    expect(mailsTo(gestor.email)).toHaveLength(0);
    expect(log.withMessage('Instagram: renovação de token adiada')).toHaveLength(2);
  });

  it('só o erro da API é tratado: outra exceção interrompe a renovação sem mexer na conta', async () => {
    const client = await createClient();
    const target = await eligible(client.id, 'IGAAtokenQuebraOJob0001');
    const api = getInstagramClient({ logger: log.logger, now: () => NOW });
    api.refreshLongLived = async () => {
      throw new TypeError('defeito inesperado');
    };
    await expect(refreshInstagramTokens({ now: NOW, logger: log.logger, api })).rejects.toThrow(
      'defeito inesperado',
    );
    const row = await account(target.id);
    expect(row?.connectionStatus).toBe('connected');
    expect(decryptSecret(row?.accessToken as string)).toBe('IGAAtokenQuebraOJob0001');
    expect(await getDb().select().from(notifications)).toHaveLength(0);
  });

  it('conta conectada sem token falha antes de chamar a API e é marcada como expirada', async () => {
    const client = await createClient();
    await createUser({ role: RoleName.Owner });
    const target = await createSocialAccount({
      clientId: client.id,
      accessToken: null,
      tokenExpiresAt: days(3),
      tokenRefreshedAt: days(-5),
    });
    expect((await run()).expired).toBe(1);
    expect(http.calls()).toHaveLength(0);
    expect((await account(target.id))?.connectionStatus).toBe('expired');
  });
});

describe('corridas', () => {
  useInlineMail();

  it('duas renovações simultâneas com erro permanente avisam uma vez (UPDATE condicional)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
    await eligible(client.id);
    http.on('GET', REFRESH).replyFixture('instagram/error_190.json', { status: 400, times: 2 });
    const [candidate] = await eligibleAccountsForRefresh(NOW);
    const api = getInstagramClient({ logger: log.logger, now: () => NOW });
    const results = await Promise.all([
      refreshSocialAccountToken(candidate as never, { api, now: NOW, logger: log.logger }),
      refreshSocialAccountToken(candidate as never, { api, now: NOW, logger: log.logger }),
    ]);
    expect(results.sort()).toEqual(['expired', 'superseded']);
    expect(mailsTo(gestor.email)).toHaveLength(1);
    expect(await getDb().select().from(notifications)).toHaveLength(1);
  });

  it('reconexão durante a chamada: o 190 que chega depois não marca a conta reconectada', async () => {
    const client = await createClient();
    const target = await eligible(client.id, 'IGAAtokenLidoAntes00001');
    const [candidate] = await eligibleAccountsForRefresh(NOW);
    // Alguém reconecta enquanto a renovação espera a API: o token muda.
    await getDb()
      .update(socialAccounts)
      .set({ accessToken: encryptSecret('IGAAtokenReconectado0001') })
      .where(eq(socialAccounts.id, target.id));
    http.on('GET', REFRESH).replyFixture('instagram/error_190.json', { status: 400 });
    const result = await refreshSocialAccountToken(candidate as never, {
      api: getInstagramClient({ logger: log.logger, now: () => NOW }),
      now: NOW,
      logger: log.logger,
    });
    expect(result).toBe('superseded');
    const row = await account(target.id);
    expect(row?.connectionStatus).toBe('connected');
    expect(decryptSecret(row?.accessToken as string)).toBe('IGAAtokenReconectado0001');
  });
});

describe('agendamento e worker', () => {
  it('renovar-tokens às 03:00 UTC no worker, com o processador registrado', () => {
    const scheduler = schedulers.find((entry) => entry.id === 'renovar-tokens');
    expect(scheduler).toMatchObject({
      job: 'refresh-social-tokens',
      pattern: '0 3 * * *',
      payload: {},
    });
    expect(processors['refresh-social-tokens']).toBeTypeOf('function');
  });

  it('o resultado do job refresh-social-tokens leva as linhas por conta e o resumo (adaptação 4)', async () => {
    const client = await createClient({ name: 'Padaria do Job' });
    await eligible(client.id, 'IGAAtokenDoProcessador01');
    http.on('GET', REFRESH).replyFixture('instagram/refresh_access_token.json');
    const job = processors['refresh-social-tokens'];
    if (job === undefined) throw new Error('sem processador');
    // O processador usa o relógio: congelado no instante do teste (só o Date).
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    try {
      // biome-ignore lint/suspicious/noExplicitAny: o contexto do job não é usado aqui
      const result = await job({}, { job: {} as any, logger: log.logger });
      expect(result).toEqual({
        refreshed: 1,
        expired: 0,
        deferred: 0,
        superseded: 0,
        lines: [`@elegivel_${client.id} (Padaria do Job): renovado`],
        summary: '1 renovado(s), 0 expirado(s), 0 adiado(s).',
      });
      expect(JSON.stringify(result)).not.toContain(NEW_TOKEN);
    } finally {
      vi.useRealTimers();
    }
  });
});
