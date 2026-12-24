import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, cloudConnections, notifications } from '@/server/db/schema';
import { getGoogleDriveClient, getOneDriveClient } from '@/server/integrations/cloud';
import { CloudApiError } from '@/server/integrations/cloud/errors';
import { schedulers } from '@/server/jobs/schedulers';
import { decryptSecret } from '@/server/lib/crypto';
import { resetEnvCache } from '@/server/lib/env';
import { refreshCloudTokens } from '@/server/modules/cloud/token-refresh';
import { refreshCloudConnection, validCloudAccessToken } from '@/server/modules/cloud/tokens';
import { ConnectionStatus, RoleName } from '@/shared/enums';
import { processors } from '@/worker/processors';
import {
  GOOGLE_API,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_FILE_ID,
  GOOGLE_RENEWED,
  GOOGLE_TOKEN_URL,
  GRAPH,
  MS_CLIENT_SECRET,
  MS_RENEWED,
  MS_RENEWED_REFRESH,
  MS_TOKEN_URL,
  ONEDRIVE_FOLDER_ID,
  ONEDRIVE_ITEM_ID,
  stubCloudEnv,
} from '../../helpers/cloud';
import { dumpRedis, resetDb } from '../../helpers/db';
import { createClient, createCloudConnection, createUser } from '../../helpers/factories';
import { type FetchMock, fixture, mockFetch } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';
import { mailsTo, useInlineMail } from '../../helpers/mail';

// CloudTokenManager, RefreshCloudTokens e os clientes HTTP (MIDIA-069 a MIDIA-073, MIDIA-210 a
// MIDIA-212, MIDIA-222 a MIDIA-241, MIDIA-262, MIDIA-325, MIDIA-372) contra Postgres e Redis
// reais, com o fetch interceptado pelas fixtures reais.

let http: FetchMock;

beforeEach(async () => {
  await resetDb();
  stubCloudEnv();
  http = mockFetch();
});

afterEach(async () => {
  await http.restore();
  vi.unstubAllEnvs();
  resetEnvCache();
});

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

async function clientWithGestor() {
  const client = await createClient({ name: 'Padaria Central' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
  return { client, gestor };
}

describe('clientes HTTP da nuvem (fixtures reais)', () => {
  it('Google: perfil, lista com os parâmetros do Laravel, metadados e download em stream com Bearer (MIDIA-225 a MIDIA-228)', async () => {
    const google = getGoogleDriveClient();
    http
      .on('GET', `${GOOGLE_API}/oauth2/v3/userinfo`, { headers: { authorization: 'Bearer tok' } })
      .replyFixture('google/userinfo.json');
    expect(await google.profile('tok')).toEqual({
      id: '109876543210987654321',
      email: 'maria@padariacentral.com.br',
      name: expect.any(String),
    });
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files`, {
        query: {
          q: "'pasta\\'x' in parents and trashed = false",
          fields: 'files(id,name,mimeType,size,modifiedTime,thumbnailLink)',
          pageSize: '100',
          orderBy: 'folder,name',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        },
      })
      .replyFixture('google/files_list.json');
    const files = await google.listChildren('tok', "pasta'x");
    expect(files.map((f) => f.name)).toEqual(['banner-promocao.jpg', 'reels-lancamento.mp4']);
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, {
        query: {
          fields: 'id,name,mimeType,size,modifiedTime,thumbnailLink',
          supportsAllDrives: 'true',
        },
      })
      .replyFixture('google/file.json');
    expect(await google.file('tok', GOOGLE_FILE_ID)).toMatchObject({
      id: GOOGLE_FILE_ID,
      name: 'banner-promocao.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 48_213,
      isFolder: false,
      thumbnailUrl: expect.stringContaining('googleusercontent'),
    });
    expect(google.isConfigured()).toBe(true);
    expect(google.apiKey()).toBe('AIzaSyChaveDaApiDaGoogle');
  });

  it('OneDrive: perfil (mail ou userPrincipalName), raiz e pasta com $select/$top/$orderby, item, download que segue o 302 sem o token (MIDIA-233 a MIDIA-236)', async () => {
    const onedrive = getOneDriveClient();
    http
      .on('GET', `${GRAPH}/me`)
      .replyJson({ id: 'abc', userPrincipalName: 'upn@x.com', displayName: 'João' });
    expect(await onedrive.profile('tok')).toEqual({ id: 'abc', email: 'upn@x.com', name: 'João' });
    http
      .on('GET', `${GRAPH}/me/drive/root/children`, {
        query: {
          $select: 'id,name,size,file,folder,lastModifiedDateTime',
          $top: '200',
          $orderby: 'name',
        },
      })
      .replyFixture('microsoft/children.json');
    const root = await onedrive.listChildren('tok', null);
    expect(root.map((i) => [i.name, i.isFolder, i.mimeType])).toEqual([
      ['Padaria Central', true, null],
      ['vitrine.jpg', false, 'image/jpeg'],
      ['precos.xlsx', false, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ]);
    http
      .on('GET', `${GRAPH}/me/drive/items/${ONEDRIVE_FOLDER_ID}/children`)
      .replyFixture('microsoft/children_pasta.json');
    expect((await onedrive.listChildren('tok', ONEDRIVE_FOLDER_ID)).map((i) => i.name)).toEqual([
      'reels-paes.mp4',
    ]);
    http
      .on('GET', `${GRAPH}/me/drive/items/${ONEDRIVE_ITEM_ID}`)
      .replyFixture('microsoft/item.json');
    expect(await onedrive.file('tok', ONEDRIVE_ITEM_ID)).toMatchObject({
      name: 'vitrine.jpg',
      thumbnailUrl: null,
    });

    const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'rj-cloud-'));
    http
      .on('GET', `${GRAPH}/me/drive/items/${ONEDRIVE_ITEM_ID}/content`, {
        headers: { authorization: 'Bearer tok' },
      })
      .reply('', {
        status: 302,
        headers: { location: 'https://cdn.sharepoint.example/preassinada?x=1' },
      });
    let auth: string | undefined = 'ainda não chamado';
    http
      .on('GET', 'https://cdn.sharepoint.example/preassinada', {
        headers: {
          authorization: (value: string) => {
            auth = value;
            return true;
          },
        } as never,
      })
      .reply(Buffer.from('conteudo-do-arquivo'));
    const result = await onedrive.download('tok', ONEDRIVE_ITEM_ID, join(dir, 'a.bin'), {
      maxBytes: 1000,
    });
    expect(result.size).toBe(19);
    expect(readFileSync(join(dir, 'a.bin'), 'utf8')).toBe('conteudo-do-arquivo');
    expect(auth).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it('erros: 404 do item, invalid_grant, rede sem a URL e corpo que não é JSON viram CloudApiError mascarado (MIDIA-238, MIDIA-239, MIDIA-158)', async () => {
    const onedrive = getOneDriveClient();
    http
      .on('GET', `${GRAPH}/me/drive/items/sumiu`)
      .replyFixture('microsoft/item_not_found.json', { status: 404 });
    const gone = await onedrive.file('tok', 'sumiu').catch((e: unknown) => e as CloudApiError);
    expect(gone).toBeInstanceOf(CloudApiError);
    expect((gone as CloudApiError).actionableMessage()).toBe(
      'O arquivo não existe mais no OneDrive ou o acesso a ele foi removido. Escolha o arquivo de novo.',
    );
    http.on('POST', MS_TOKEN_URL).replyFixture('microsoft/invalid_grant.json', { status: 400 });
    const grant = await onedrive.refresh('M.C5.refresh').catch((e: unknown) => e as CloudApiError);
    expect((grant as CloudApiError).isAuthorizationLost()).toBe(true);
    expect((grant as CloudApiError).message).not.toContain(MS_CLIENT_SECRET);
    http.on('GET', `${GRAPH}/me`).replyWithError(new Error('ECONNRESET tok-na-url'));
    const network = await onedrive.profile('tok-na-url').catch((e: unknown) => e as CloudApiError);
    expect((network as CloudApiError).network).toBe(true);
    expect((network as CloudApiError).message).not.toContain('tok-na-url');
    http.on('GET', `${GRAPH}/me`).reply('<html>proxy</html>');
    const malformed = await onedrive.profile('tok').catch((e: unknown) => e as CloudApiError);
    expect((malformed as CloudApiError).message).toContain(
      'Resposta inesperada do OneDrive: corpo não é JSON',
    );
    http.on('POST', GOOGLE_TOKEN_URL).replyJson({ expires_in: 10 });
    const missing = await getGoogleDriveClient()
      .refresh('1//refreshQualquerDeTeste')
      .catch((e: unknown) => e as CloudApiError);
    expect((missing as CloudApiError).message).toBe(
      'Resposta inesperada do Google Drive: campo "access_token" ausente',
    );
  });

  it('leitura das respostas: item sem name vira "sem nome"; token sem expires_in vale 3600 s; refresh_token que não é texto vira null (MIDIA-228, MIDIA-073)', async () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const google = getGoogleDriveClient({ now: () => now });
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`)
      .replyJson({ id: GOOGLE_FILE_ID, mimeType: 'image/jpeg', size: '2048' });
    expect(await google.file('tok', GOOGLE_FILE_ID)).toMatchObject({
      id: GOOGLE_FILE_ID,
      name: 'sem nome',
      sizeBytes: 2048,
    });
    // OneDrive: o mesmo "sem nome" (MIDIA-236).
    http
      .on('GET', `${GRAPH}/me/drive/items/${ONEDRIVE_ITEM_ID}`)
      .replyJson({ id: ONEDRIVE_ITEM_ID, size: 4096, file: { mimeType: 'image/png' } });
    expect(await getOneDriveClient({ now: () => now }).file('tok', ONEDRIVE_ITEM_ID)).toMatchObject(
      { id: ONEDRIVE_ITEM_ID, name: 'sem nome', mimeType: 'image/png', sizeBytes: 4096 },
    );
    // Google: sem expires_in → agora + 3600 s; refresh_token número → null.
    http
      .on('POST', GOOGLE_TOKEN_URL)
      .replyJson({ access_token: 'ya29.semValidade', refresh_token: 12345, scope: '' });
    const renewed = await google.refresh('1//refreshQualquerDeTeste');
    expect(renewed.accessToken).toBe('ya29.semValidade');
    expect(renewed.expiresAt.getTime() - now.getTime()).toBe(3_600_000);
    expect(renewed.refreshToken).toBeNull();
    expect(renewed.scopes).toEqual([]);
    // Microsoft: o mesmo, com refresh_token objeto.
    http
      .on('POST', MS_TOKEN_URL)
      .replyJson({ access_token: 'EwB.semValidade', refresh_token: { valor: 'x' } });
    const ms = await getOneDriveClient({ now: () => now }).refresh('M.C5.refresh');
    expect(ms.expiresAt.getTime() - now.getTime()).toBe(3_600_000);
    expect(ms.refreshToken).toBeNull();
    http.assertDone();
  });

  it('perfil da conta e nome do arquivo com NUL e controles de direção saem limpos (Google e OneDrive)', async () => {
    const google = getGoogleDriveClient();
    http.on('GET', `${GOOGLE_API}/oauth2/v3/userinfo`).replyJson({
      sub: '1\u000004',
      email: 'maria\u0000@x.com',
      name: 'Maria\u202e gpj.exe',
    });
    expect(await google.profile('tok')).toEqual({
      id: '104',
      email: 'maria@x.com',
      name: 'Maria gpj.exe',
    });
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`)
      .replyJson({ id: GOOGLE_FILE_ID, name: 'foto\u202egnp.exe', mimeType: 'image/jpeg' });
    expect((await google.file('tok', GOOGLE_FILE_ID)).name).toBe('fotognp.exe');

    const onedrive = getOneDriveClient();
    // Só controles: vira nulo e o rótulo cai no seguinte (userPrincipalName).
    http.on('GET', `${GRAPH}/me`).replyJson({
      id: 'a\u200fbc',
      mail: '\u0000\u2066',
      userPrincipalName: 'upn\u0000@x.com',
      displayName: 'Jo\u0000ão\u2069',
    });
    expect(await onedrive.profile('tok')).toEqual({
      id: 'abc',
      email: 'upn@x.com',
      name: 'João',
    });
    http
      .on('GET', `${GRAPH}/me/drive/items/${ONEDRIVE_ITEM_ID}`)
      .replyJson({ id: ONEDRIVE_ITEM_ID, name: 'vi\u0000trine\u061c.jpg', file: {} });
    expect((await onedrive.file('tok', ONEDRIVE_ITEM_ID)).name).toBe('vitrine.jpg');
    http.assertDone();
  });

  it('download acima do teto para no meio e apaga o parcial (MIDIA-257)', async () => {
    const { mkdtempSync, existsSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'rj-cloud-'));
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, { query: { alt: 'media' } })
      .reply(Buffer.alloc(2000, 1));
    const error = (await getGoogleDriveClient()
      .download('tok', GOOGLE_FILE_ID, join(dir, 'x.bin'), { maxBytes: 1000 })
      .catch((e: unknown) => e)) as Error;
    expect(error?.name).toBe('CloudDownloadTooLargeError');
    expect(existsSync(join(dir, 'x.bin'))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('token válido e renovação', () => {
  it('Google: renova o vencido, mantém o refresh token (a Google não devolve outro) e audita sem token (MIDIA-069, MIDIA-072, MIDIA-224, MIDIA-363)', async () => {
    const { client } = await clientWithGestor();
    const connection = await createCloudConnection({
      clientId: client.id,
      state: 'expiredToken',
      refreshToken: '1//refreshFixo',
    });
    let body = '';
    http
      .on('POST', GOOGLE_TOKEN_URL, {
        body: (b) => {
          body = b;
          return true;
        },
      })
      .replyFixture('google/token_refreshed.json');
    const log = captureLogger();
    expect(await validCloudAccessToken(connection, { logger: log.logger })).toBe(GOOGLE_RENEWED);
    const params = new URLSearchParams(body);
    expect([
      params.get('grant_type'),
      params.get('refresh_token'),
      params.get('client_secret'),
    ]).toEqual(['refresh_token', '1//refreshFixo', GOOGLE_CLIENT_SECRET]);
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connection.id));
    expect(decryptSecret(row?.refreshToken ?? '')).toBe('1//refreshFixo');
    expect(row?.status).toBe(ConnectionStatus.Connected);
    expect(log.withMessage('Nuvem: token renovado')).toHaveLength(1);
    const audit = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.subjectType, 'cloud_connection'));
    expect(audit.some((a) => a.event === 'updated')).toBe(true);
    expect(JSON.stringify(audit) + log.text()).not.toContain(GOOGLE_RENEWED);
    // Token válido: devolve o guardado sem chamar a API.
    const [fresh] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connection.id));
    expect(await validCloudAccessToken(fresh as typeof connection)).toBe(GOOGLE_RENEWED);
    expect(http.calls()).toHaveLength(1);
  });

  it('duas renovações simultâneas chamam o provedor uma vez e a Microsoft troca o refresh token (MIDIA-232, MIDIA-372)', async () => {
    const { client } = await clientWithGestor();
    const connection = await createCloudConnection({
      clientId: client.id,
      state: 'onedrive',
      tokenExpiresAt: new Date(Date.now() - 60_000),
    });
    http.on('POST', MS_TOKEN_URL).replyFixture('microsoft/token_refreshed.json', { delay: 150 });
    const [a, b] = await Promise.all([
      validCloudAccessToken(connection),
      validCloudAccessToken(connection),
    ]);
    expect([a, b]).toEqual([MS_RENEWED, MS_RENEWED]);
    expect(http.calls().filter((c) => c.method === 'POST')).toHaveLength(1);
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connection.id));
    expect(decryptSecret(row?.refreshToken ?? '')).toBe(MS_RENEWED_REFRESH);
  });

  it('refresh recusado marca expired com a instrução e avisa uma vez, mesmo com duas renovações ao mesmo tempo (MIDIA-071, MIDIA-262, MIDIA-287)', async () => {
    const { client, gestor } = await clientWithGestor();
    const connection = await createCloudConnection({ clientId: client.id, state: 'expiredToken' });
    // Duas respostas à disposição, mas uma chamada só, na ordem que for: a renovação trava a
    // linha (FOR UPDATE) com a chamada dentro, e a segunda acha a conexão já expirada.
    http
      .on('POST', GOOGLE_TOKEN_URL)
      .replyFixture('google/invalid_grant.json', { status: 400, times: 2 });
    const results = await Promise.allSettled([
      refreshCloudConnection(connection.id),
      refreshCloudConnection(connection.id),
    ]);
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    expect(http.calls().filter((call) => call.method === 'POST')).toHaveLength(1);
    for (const r of results) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(CloudApiError);
      expect(((r as PromiseRejectedResult).reason as CloudApiError).isAuthorizationLost()).toBe(
        true,
      );
    }
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connection.id));
    expect(row?.status).toBe(ConnectionStatus.Expired);
    expect(row?.lastError).toContain('Reconectar');
    expect(await getDb().select().from(notifications)).toHaveLength(1);
    const mails = mailsTo(gestor.email);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.subject).toBe('Reconecte o Google Drive de Padaria Central');
  });

  it('sem refresh token: expired com "não tem token de renovação" antes de chamar a API (MIDIA-070, MIDIA-166)', async () => {
    const { client } = await clientWithGestor();
    const connection = await createCloudConnection({
      clientId: client.id,
      state: 'expiredToken',
      refreshToken: null,
    });
    const error = (await validCloudAccessToken(connection).catch(
      (e: unknown) => e,
    )) as CloudApiError;
    expect(error.isAuthorizationLost()).toBe(true);
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connection.id));
    expect(row?.lastError).toBe(
      'A conexão com o Google Drive não tem token de renovação. Clique em "Reconectar" e autorize novamente.',
    );
    expect(http.calls()).toHaveLength(0);
  });
});

describe('renovação diária (renovar-tokens-nuvem)', () => {
  it('renova a Google, expira a Microsoft com o aviso ao gestor (uma vez), ignora a já expirada e resume (MIDIA-210 a MIDIA-212, MIDIA-325)', async () => {
    const { client, gestor } = await clientWithGestor();
    const google = await createCloudConnection({ clientId: client.id });
    const microsoft = await createCloudConnection({ clientId: client.id, state: 'onedrive' });
    const already = await createCloudConnection({ clientId: client.id, state: 'expired' });
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token_refreshed.json');
    http.on('POST', MS_TOKEN_URL).replyFixture('microsoft/invalid_grant.json', { status: 400 });
    const log = captureLogger();
    const result = await refreshCloudTokens({ logger: log.logger });
    expect(result.summary).toBe('1 renovada(s), 1 expirada(s), 0 adiada(s).');
    expect(result.lines[0]).toMatch(/\(Google Drive\): renovado\.$/);
    expect(result.lines[1]).toContain(
      '(OneDrive): acesso perdido — O OneDrive não reconhece mais o acesso',
    );
    const rows = await getDb().select().from(cloudConnections);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(decryptSecret(byId.get(google.id)?.accessToken ?? '')).toBe(GOOGLE_RENEWED);
    expect(byId.get(microsoft.id)?.status).toBe(ConnectionStatus.Expired);
    expect(byId.get(already.id)?.updatedAt.getTime()).toBe(already.updatedAt.getTime());
    const rowsNotified = await getDb().select().from(notifications);
    expect(rowsNotified).toHaveLength(1);
    expect(rowsNotified[0]?.data).toMatchObject({
      tipo: 'conexao_nuvem_expirada',
      provedor: 'onedrive',
    });
    expect(mailsTo(gestor.email)).toHaveLength(1);
    expect(log.text() + (await dumpRedis())).not.toContain(GOOGLE_RENEWED);
    const scheduler = schedulers.find((s) => s.id === 'renovar-tokens-nuvem');
    expect(scheduler).toMatchObject({ job: 'refresh-cloud-tokens', pattern: '20 3 * * *' });
  });

  it('falha transitória (5xx) adia sem mudar a conexão; exceção que não é da API interrompe (MIDIA-212)', async () => {
    const { client } = await clientWithGestor();
    const connection = await createCloudConnection({ clientId: client.id });
    http
      .on('POST', GOOGLE_TOKEN_URL)
      .replyJson({ error: { code: 503, message: 'backend' } }, { status: 503 });
    const result = await refreshCloudTokens();
    expect(result.summary).toBe('0 renovada(s), 0 expirada(s), 1 adiada(s).');
    expect(result.lines[0]).toContain('adiado — O Google Drive está instável');
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connection.id));
    expect(row?.status).toBe(ConnectionStatus.Connected);
    await expect(
      refreshCloudTokens({
        storage: () => {
          throw new Error('defeito');
        },
      }),
    ).rejects.toThrow('defeito');
    expect(fixture('google/token.json')).toBeTruthy();
  });

  it('o resultado do job refresh-cloud-tokens leva as linhas e o resumo, sem token', async () => {
    const { client } = await clientWithGestor();
    await createCloudConnection({ clientId: client.id });
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token_refreshed.json');
    const job = processors['refresh-cloud-tokens'];
    if (job === undefined) throw new Error('sem processador');
    const log = captureLogger();
    // biome-ignore lint/suspicious/noExplicitAny: o contexto do job não é usado aqui
    const result = (await job({}, { job: {} as any, logger: log.logger })) as {
      lines: string[];
      summary: string;
    };
    expect(result).toMatchObject({ refreshed: 1, expired: 0, deferred: 0 });
    expect(result.summary).toBe('1 renovada(s), 0 expirada(s), 0 adiada(s).');
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatch(/\(Google Drive\): renovado\.$/);
    expect(JSON.stringify(result)).not.toContain(GOOGLE_RENEWED);
  });
});
