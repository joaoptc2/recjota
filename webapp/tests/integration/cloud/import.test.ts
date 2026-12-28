import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { cloudConnections, mediaAssets, notifications } from '@/server/db/schema';
import { getQueue, getRedis, JobName, QueueName } from '@/server/jobs/queues';
import { decryptSecret } from '@/server/lib/crypto';
import { resetEnvCache } from '@/server/lib/env';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { listCloudFolder } from '@/server/modules/cloud/browse';
import {
  type CloudImportJob,
  cloudImportStatuses,
  requestCloudImport,
  runCloudImport,
} from '@/server/modules/cloud/import';
import { eraseClient } from '@/server/modules/lgpd/erase';
import { createMediaFolder } from '@/server/modules/media/actions/folders';
import { detectMime, renderDerivatives } from '@/server/modules/media/media-tools';
import { getStorage } from '@/server/storage';
import { ConnectionStatus, MediaProcessingStatus, MediaSource, RoleName } from '@/shared/enums';
import { CLOUD_MESSAGES } from '@/shared/rules/cloud';
import { contextFor } from '../../helpers/auth';
import {
  cloudAsset,
  GOOGLE_ACCESS,
  GOOGLE_API,
  GOOGLE_FILE_ID,
  GOOGLE_REFRESH,
  GOOGLE_RENEWED,
  GOOGLE_TOKEN_URL,
  GRAPH,
  MS_ACCESS,
  ONEDRIVE_FOLDER_ID,
  ONEDRIVE_ITEM_ID,
  stubCloudEnv,
} from '../../helpers/cloud';
import { dumpRedis, resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createCloudConnection,
  createMediaAsset,
  createUser,
} from '../../helpers/factories';
import { type FetchMock, fixture, mockFetch } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import {
  jpeg,
  makeVideo,
  requireFfmpeg,
  setupTemporaryStorage,
  skipVideoTests,
} from '../../helpers/media';

// As ferramentas de mídia continuam as de verdade; os espiões só contam as chamadas (o conteúdo
// igual ao da mídia já vinculada não passa de novo por elas, MIDIA-085).
vi.mock('@/server/modules/media/media-tools', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/modules/media/media-tools')>();
  return {
    ...actual,
    detectMime: vi.fn(actual.detectMime),
    renderDerivatives: vi.fn(actual.renderDerivatives),
  };
});

// ImportCloudFile, CloudPicker::items/import (MIDIA-081 a MIDIA-095, MIDIA-143 a MIDIA-150,
// MIDIA-245, MIDIA-257, MIDIA-258, MIDIA-339, MIDIA-349, MIDIA-350, MIDIA-395, MIDIA-399,
// MIDIA-401, MIDIA-406) contra Postgres, Redis e disco reais, com o fetch interceptado.

const storage = setupTemporaryStorage('rj-cloud-import-');
const scratch = mkdtempSync(path.join(tmpdir(), 'rj-cloud-src-'));

let http: FetchMock;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  stubCloudEnv();
  http = mockFetch();
});

afterEach(async () => {
  await http.restore();
  vi.unstubAllEnvs();
  process.env.STORAGE_PATH = storage.root();
  resetEnvCache();
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const FILE_FIELDS = 'id,name,mimeType,size,modifiedTime,thumbnailLink';

async function setup(role: RoleName = RoleName.Gestor) {
  const client = await createClient({ name: 'Padaria Central' });
  const user = await createUser({ role, clients: [{ id: client.id }] });
  const google = await createCloudConnection({
    clientId: client.id,
    userId: user.id,
    accessToken: GOOGLE_ACCESS,
    refreshToken: GOOGLE_REFRESH,
  });
  return { client, user, google, ctx: await contextFor(user) };
}

function mockGoogleFile(data: unknown = fixture('google/file.json'), times = 1) {
  http
    .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, {
      query: { fields: FILE_FIELDS, supportsAllDrives: 'true' },
      headers: { authorization: `Bearer ${GOOGLE_ACCESS}` },
    })
    .replyJson(data, { times });
}

function mockGoogleDownload(content: Buffer, times = 1, token = GOOGLE_ACCESS) {
  http
    .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, {
      query: { alt: 'media', supportsAllDrives: 'true' },
      headers: { authorization: `Bearer ${token}` },
    })
    .reply(content, { times });
}

/** Pede a importação e devolve o job enfileirado (o worker não roda nos testes). */
async function requestOne(
  ctx: Awaited<ReturnType<typeof contextFor>>,
  connectionUlid: string,
  fileId = GOOGLE_FILE_ID,
  folderUlid: string | null = null,
) {
  const { statuses } = await requestCloudImport(ctx, {
    connectionUlid,
    folderUlid,
    fileIds: [fileId],
  });
  const jobs = await getQueue(QueueName.Default).getJobs(['waiting', 'prioritized']);
  const job = jobs.find(
    (item) => item.name === JobName.ImportCloudFile && item.data.importId === statuses[0]?.id,
  );
  return { statuses, job: job?.data as CloudImportJob | undefined, jobOptions: job?.opts };
}

function tempFiles(): string[] {
  const dir = path.join(storage.root(), 'tmp');
  return existsSync(dir) ? readdirSync(dir) : [];
}

describe('seletor: listagem de pastas', () => {
  it('OneDrive: raiz e pasta com pasta, imagem e "não é mídia"; Google: o que já foi escolhido (MIDIA-093, MIDIA-094, MIDIA-204)', async () => {
    const { client, user, google, ctx } = await setup();
    const onedrive = await createCloudConnection({
      clientId: client.id,
      userId: user.id,
      state: 'onedrive',
      accessToken: MS_ACCESS,
    });
    http
      .on('GET', `${GRAPH}/me/drive/root/children`, {
        headers: { authorization: `Bearer ${MS_ACCESS}` },
      })
      .replyFixture('microsoft/children.json');
    const root = await listCloudFolder(ctx, { connectionUlid: onedrive.ulid, folderId: null });
    expect(root).toEqual({
      kind: 'items',
      items: [
        {
          id: ONEDRIVE_FOLDER_ID,
          name: 'Padaria Central',
          kind: 'folder',
          isMedia: false,
          sizeLabel: null,
        },
        {
          id: ONEDRIVE_ITEM_ID,
          name: 'vitrine.jpg',
          kind: 'image',
          isMedia: true,
          sizeLabel: '47 KB',
        },
        {
          id: '01PLANILHA00000000000000000000000',
          name: 'precos.xlsx',
          kind: 'other',
          isMedia: false,
          sizeLabel: '12 KB',
        },
      ],
    });
    http
      .on('GET', `${GRAPH}/me/drive/items/${ONEDRIVE_FOLDER_ID}/children`)
      .replyFixture('microsoft/children_pasta.json');
    const folder = await listCloudFolder(ctx, {
      connectionUlid: onedrive.ulid,
      folderId: ONEDRIVE_FOLDER_ID,
    });
    expect(folder.kind === 'items' && folder.items.map((item) => [item.name, item.kind])).toEqual([
      ['reels-paes.mp4', 'video'],
    ]);

    http.on('GET', `${GOOGLE_API}/drive/v3/files`).replyFixture('google/files_list.json');
    const chosen = await listCloudFolder(ctx, { connectionUlid: google.ulid, folderId: null });
    expect(chosen.kind === 'items' && chosen.items.map((item) => item.name)).toEqual([
      'banner-promocao.jpg',
      'reels-lancamento.mp4',
    ]);
    http.assertDone();
  });

  it('erro do provedor aparece junto da lista; conexão a refazer devolve o last_error sem chamar a API (MIDIA-145, MIDIA-395)', async () => {
    const { client, user, google, ctx } = await setup();
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files`)
      .replyJson({ error: { code: 503 } }, { status: 503 });
    expect(await listCloudFolder(ctx, { connectionUlid: google.ulid, folderId: null })).toEqual({
      kind: 'error',
      message: 'O Google Drive está instável no momento. Tente de novo em alguns minutos.',
    });
    const expired = await createCloudConnection({
      clientId: client.id,
      userId: user.id,
      state: 'expired',
    });
    const before = http.calls().length;
    expect(await listCloudFolder(ctx, { connectionUlid: expired.ulid, folderId: null })).toEqual({
      kind: 'broken',
      message:
        'O Google Drive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.',
    });
    expect(http.calls()).toHaveLength(before);
  });

  it('renovação recusada ao listar vira a caixa "precisa ser refeita" (broken), com a conexão expirada e o aviso (MIDIA-395)', async () => {
    const { client, user, ctx } = await setup();
    const google = await createCloudConnection({
      clientId: client.id,
      userId: user.id,
      state: 'expiredToken',
      refreshToken: GOOGLE_REFRESH,
    });
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/invalid_grant.json', { status: 400 });
    const message =
      'O Google Drive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.';
    expect(await listCloudFolder(ctx, { connectionUlid: google.ulid, folderId: null })).toEqual({
      kind: 'broken',
      message,
    });
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, google.id));
    expect(row).toMatchObject({ status: ConnectionStatus.Expired, lastError: message });
    // Sem chamar a lista: a renovação recusada já diz o que fazer.
    expect(http.calls().map((call) => new URL(call.fullUrl).host)).toEqual([
      'oauth2.googleapis.com',
    ]);
  });

  it('401 da lista com o token guardado ainda válido: a renovação confirma; recusada → broken, conexão expired e o aviso uma vez, mesmo com duas listagens ao mesmo tempo (MIDIA-262, MIDIA-395)', async () => {
    const { user, google, ctx } = await setup();
    // A Google revogou o acesso: o token guardado (ainda dentro da validade) recebe 401.
    // Persistente: a segunda listagem só chama a lista se ler a conexão antes de a primeira
    // marcá-la expirada; depois disso ela responde pelo last_error, sem chamar o provedor.
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files`, {
        headers: { authorization: `Bearer ${GOOGLE_ACCESS}` },
      })
      .replyJson(
        { error: { code: 401, message: 'Invalid Credentials', status: 'UNAUTHENTICATED' } },
        { status: 401, persist: true },
      );
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/invalid_grant.json', { status: 400 });
    const message =
      'O Google Drive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.';
    const input = { connectionUlid: google.ulid, folderId: null };
    expect(await Promise.all([listCloudFolder(ctx, input), listCloudFolder(ctx, input)])).toEqual([
      { kind: 'broken', message },
      { kind: 'broken', message },
    ]);
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, google.id));
    expect(row).toMatchObject({ status: ConnectionStatus.Expired, lastError: message });
    // Uma renovação só (a segunda listagem esperou a trava e achou a conexão já expirada) e um
    // aviso só.
    expect(http.calls().filter((call) => call.fullUrl === GOOGLE_TOKEN_URL)).toHaveLength(1);
    const listCalls = http
      .calls()
      .filter((call) => new URL(call.fullUrl).pathname === '/drive/v3/files').length;
    expect(listCalls).toBeGreaterThanOrEqual(1);
    expect(listCalls).toBeLessThanOrEqual(2);
    expect(mailsTo(user.email).map((mail) => mail.subject)).toEqual([
      'Reconecte o Google Drive de Padaria Central',
    ]);
    http.assertDone();
    // Daí em diante, a caixa "Reconectar" vem do last_error, sem chamar o provedor.
    const before = http.calls().length;
    expect(await listCloudFolder(ctx, input)).toEqual({ kind: 'broken', message });
    expect(http.calls()).toHaveLength(before);
  });

  it('401 da lista com a renovação aceita: repete a lista com o token novo e a conexão continua conectada; 401 de novo com o token novo → expired com o aviso (MIDIA-262)', async () => {
    const { user, google, ctx } = await setup();
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files`, {
        headers: { authorization: `Bearer ${GOOGLE_ACCESS}` },
      })
      .replyJson({ error: { code: 401, status: 'UNAUTHENTICATED' } }, { status: 401 });
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token_refreshed.json');
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files`, {
        headers: { authorization: `Bearer ${GOOGLE_RENEWED}` },
      })
      .replyFixture('google/files_list.json');
    const input = { connectionUlid: google.ulid, folderId: null };
    const listing = await listCloudFolder(ctx, input);
    expect(listing.kind).toBe('items');
    let [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, google.id));
    expect(row?.status).toBe(ConnectionStatus.Connected);
    expect(decryptSecret(row?.accessToken ?? '')).toBe(GOOGLE_RENEWED);
    expect(mailsTo(user.email)).toEqual([]);
    http.assertDone();

    // O provedor renova, mas recusa o acesso também com o token novo: a conexão é marcada.
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files`, {
        headers: { authorization: `Bearer ${GOOGLE_RENEWED}` },
      })
      .replyJson({ error: { code: 401, status: 'UNAUTHENTICATED' } }, { status: 401 });
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token_refreshed.json');
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files`, {
        headers: { authorization: `Bearer ${GOOGLE_RENEWED}` },
      })
      .replyJson({ error: { code: 401, status: 'UNAUTHENTICATED' } }, { status: 401 });
    expect(await listCloudFolder(ctx, input)).toEqual({
      kind: 'broken',
      message:
        'O Google Drive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.',
    });
    [row] = await getDb().select().from(cloudConnections).where(eq(cloudConnections.id, google.id));
    expect(row?.status).toBe(ConnectionStatus.Expired);
    expect(mailsTo(user.email).map((mail) => mail.subject)).toEqual([
      'Reconecte o Google Drive de Padaria Central',
    ]);
    http.assertDone();
  });

  it('toda listagem autoriza: conexão de outro cliente 403 por ULID, aprovador do cliente 403, ULID malformado 404 (MIDIA-339)', async () => {
    const { ctx } = await setup();
    const foreign = await createCloudConnection({});
    await expect(
      listCloudFolder(ctx, { connectionUlid: foreign.ulid, folderId: null }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      listCloudFolder(ctx, { connectionUlid: 'nao-e-ulid', folderId: null }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      listCloudFolder(ctx, { connectionUlid: foreign.ulid, folderId: 'pasta\u0000x' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    const viewer = await setup(RoleName.ClientViewer);
    await expect(
      listCloudFolder(viewer.ctx, { connectionUlid: viewer.google.ulid, folderId: null }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(http.calls()).toHaveLength(0);
  });
});

describe('importação', () => {
  it('Google: pedido enfileira sem segredo, o job baixa em stream, valida, gera os derivados e cria a mídia com a referência (MIDIA-081 a MIDIA-084, MIDIA-088, MIDIA-089, MIDIA-350)', async () => {
    const { client, user, google, ctx } = await setup();
    const { folder } = await createMediaFolder(ctx, {
      clientUlid: client.ulid,
      parentUlid: null,
      name: 'Campanha',
    });
    const log = captureLogger();
    const { statuses, job, jobOptions } = await requestOne(
      ctx,
      google.ulid,
      GOOGLE_FILE_ID,
      folder.ulid,
    );
    expect(statuses).toEqual([
      { id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), state: 'pending', name: null },
    ]);
    expect(job).toEqual({
      importId: statuses[0]?.id,
      connectionId: google.id,
      clientId: client.id,
      fileId: GOOGLE_FILE_ID,
      folderId: folder.id,
      userId: user.id,
    });
    expect(jobOptions).toMatchObject({ removeOnComplete: true, removeOnFail: true });
    expect(http.calls()).toHaveLength(0);

    const content = await jpeg(640, 800);
    mockGoogleFile();
    mockGoogleDownload(content);
    expect(await runCloudImport(job as CloudImportJob, { logger: log.logger })).toBe('imported');
    http.assertDone();

    const [asset] = await getDb().select().from(mediaAssets);
    expect(asset).toMatchObject({
      clientId: client.id,
      uploadedBy: user.id,
      folderId: folder.id,
      source: MediaSource.GoogleDrive,
      externalFileId: GOOGLE_FILE_ID,
      externalAccountId: google.id,
      filename: 'banner-promocao.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: content.length,
      width: 640,
      height: 800,
      durationMs: null,
      checksum: createHash('sha256').update(content).digest('hex'),
      localPath: null,
      processingStatus: MediaProcessingStatus.Ready,
    });
    const files = getStorage();
    expect(await files.stat(asset?.localThumbPath ?? '')).not.toBeNull();
    expect(await files.stat(asset?.localPreviewPath ?? '')).not.toBeNull();
    expect(tempFiles()).toEqual([]);

    expect(await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] })).toEqual([
      {
        id: statuses[0]?.id,
        state: 'imported',
        name: 'banner-promocao.jpg',
        message: '"banner-promocao.jpg" entrou na biblioteca.',
        assetUlid: asset?.ulid,
      },
    ]);
    // Situação é só de quem pediu; id desconhecido vira "não terminou".
    const other = await contextFor(
      await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] }),
    );
    expect(await cloudImportStatuses(other, { ids: [statuses[0]?.id] })).toEqual([]);
    expect(await cloudImportStatuses(ctx, { ids: ['A'.repeat(22)] })).toEqual([
      {
        id: 'A'.repeat(22),
        state: 'failed',
        name: null,
        message:
          'A importação deste arquivo não terminou (o servidor pode ter reiniciado). Importe o arquivo de novo.',
      },
    ]);
    expect(await cloudImportStatuses(ctx, { ids: ['curto'] })).toEqual([]);

    // Segredos: nada no Redis (job, situação), nos logs nem na situação.
    const redis = await dumpRedis();
    const connection = (await getDb().select().from(cloudConnections))[0];
    const plainAccess = decryptSecret(connection?.accessToken ?? '');
    for (const secret of [GOOGLE_ACCESS, GOOGLE_REFRESH, plainAccess]) {
      expect(redis).not.toContain(secret);
      expect(log.text()).not.toContain(secret);
    }
  });

  it('cliente excluído de vez (LGPD) enquanto o arquivo era importado: a transação vê o cliente sumido, recusa com a mensagem, apaga os derivados gravados e nada entra na biblioteca (ARQUITETURA §30)', async () => {
    const { client, ctx, google } = await setup();
    const { statuses, job } = await requestOne(ctx, google.ulid);
    mockGoogleFile();
    mockGoogleDownload(await jpeg(640, 800));
    const real = vi.mocked(renderDerivatives).getMockImplementation();
    vi.mocked(renderDerivatives).mockImplementationOnce(async (...args) => {
      // A exclusão inteira (commit e arquivos) acontece entre o download e a gravação.
      await eraseClient(client.id, { causerId: null });
      if (real === undefined) throw new Error('sem implementação real');
      return real(...args);
    });

    expect(await runCloudImport(job as CloudImportJob, { logger: captureLogger().logger })).toBe(
      'failed',
    );
    expect(await getDb().select().from(mediaAssets)).toEqual([]);
    const leftovers = existsSync(path.join(storage.root(), `clients/${client.id}`))
      ? readdirSync(path.join(storage.root(), `clients/${client.id}`), { recursive: true }).filter(
          (entry) => /\.webp$/.test(String(entry)),
        )
      : [];
    expect(leftovers).toEqual([]);
    expect(tempFiles()).toEqual([]);
    expect(await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] })).toEqual([
      {
        id: statuses[0]?.id,
        state: 'failed',
        name: 'banner-promocao.jpg',
        message: CLOUD_MESSAGES.importClientGone,
      },
    ]);
  });

  it('o mesmo arquivo de novo, sem mudança no provedor (data e tamanho), devolve o existente sem baixar, com "já estava na biblioteca" (MIDIA-085, MIDIA-349)', async () => {
    const { google, ctx } = await setup();
    // Importado depois da última alteração no Drive (a fixture diz 2026-09-20), com o tamanho dela.
    const existing = await cloudAsset(google, GOOGLE_FILE_ID, {
      filename: 'banner-promocao.jpg',
      sizeBytes: 48213,
      createdAt: new Date('2026-10-01T12:00:00Z'),
    });
    const { statuses, job } = await requestOne(ctx, google.ulid);
    expect(statuses).toEqual([{ id: expect.any(String), state: 'pending', name: null }]);
    mockGoogleFile();
    expect(await runCloudImport(job as CloudImportJob)).toBe('already');
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toEqual({
      id: statuses[0]?.id,
      state: 'already',
      name: 'banner-promocao.jpg',
      message: '"banner-promocao.jpg" já estava na biblioteca; nada foi importado de novo.',
      assetUlid: existing.ulid,
    });
    // Só os metadados: nada foi baixado.
    expect(http.calls().filter((call) => call.fullUrl.includes('alt=media'))).toHaveLength(0);
    http.assertDone();
    expect(await getDb().select({ id: mediaAssets.id }).from(mediaAssets)).toHaveLength(1);
    expect(tempFiles()).toEqual([]);
  });

  it('mídia vinculada na lixeira não conta como já vinculada nem como duplicata: reimportar o mesmo arquivo cria uma mídia nova (MIDIA-243)', async () => {
    const { google, ctx } = await setup();
    const content = await jpeg(320, 320);
    // A mídia que veio deste arquivo foi excluída (soft delete), com o mesmo conteúdo.
    const trashed = await cloudAsset(google, GOOGLE_FILE_ID, {
      filename: 'banner-promocao.jpg',
      sizeBytes: 48213,
      createdAt: new Date('2026-10-01T12:00:00Z'),
      checksum: createHash('sha256').update(content).digest('hex'),
      deletedAt: new Date('2026-10-02T12:00:00Z'),
    });
    const { statuses, job } = await requestOne(ctx, google.ulid);
    mockGoogleFile();
    mockGoogleDownload(content);
    expect(await runCloudImport(job as CloudImportJob)).toBe('imported');
    const assets = await getDb().select().from(mediaAssets);
    expect(assets).toHaveLength(2);
    const fresh = assets.find((asset) => asset.id !== trashed.id);
    expect(fresh).toMatchObject({ externalFileId: GOOGLE_FILE_ID, deletedAt: null });
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
      state: 'imported',
      assetUlid: fresh?.ulid,
    });
    http.assertDone();
  });

  it('arquivo já vinculado que sumiu no provedor, ou com o provedor fora do ar, continua devolvendo o existente (MIDIA-349)', async () => {
    const { google, ctx } = await setup();
    const existing = await cloudAsset(google, GOOGLE_FILE_ID, { filename: 'banner-promocao.jpg' });
    const replies: Array<(reply: ReturnType<FetchMock['on']>) => void> = [
      (reply) => reply.replyFixture('google/file_not_found.json', { status: 404 }),
      (reply) => reply.replyJson({ error: { code: 503 } }, { status: 503 }),
    ];
    for (const respond of replies) {
      const { statuses, job } = await requestOne(ctx, google.ulid);
      respond(
        http.on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, {
          query: { fields: FILE_FIELDS },
        }),
      );
      expect(await runCloudImport(job as CloudImportJob)).toBe('already');
      expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
        state: 'already',
        assetUlid: existing.ulid,
      });
    }
    http.assertDone();
  });

  it('arquivo alterado no provedor depois do import: escolher de novo baixa, confere o SHA-256 e cria a versão nova como outra mídia; a anterior fica (MIDIA-400, MIDIA-085)', async () => {
    const { google, ctx } = await setup();
    const before = await jpeg(300, 300);
    const old = await cloudAsset(google, GOOGLE_FILE_ID, {
      filename: 'banner-promocao.jpg',
      checksum: createHash('sha256').update(before).digest('hex'),
      sizeBytes: 48213,
      createdAt: new Date('2026-09-01T12:00:00Z'),
    });
    // O Drive diz que mudou depois do import (2026-09-20) e o conteúdo é outro.
    const after = await jpeg(301, 300);
    let { statuses, job } = await requestOne(ctx, google.ulid);
    mockGoogleFile();
    mockGoogleDownload(after);
    expect(await runCloudImport(job as CloudImportJob)).toBe('imported');
    const assets = await getDb().select().from(mediaAssets).orderBy(mediaAssets.id);
    expect(assets).toHaveLength(2);
    const fresh = assets[1];
    expect(fresh).toMatchObject({
      externalAccountId: google.id,
      externalFileId: GOOGLE_FILE_ID,
      checksum: createHash('sha256').update(after).digest('hex'),
      width: 301,
      deletedAt: null,
    });
    expect(assets[0]).toMatchObject({ id: old.id, checksum: old.checksum, deletedAt: null });
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toEqual({
      id: statuses[0]?.id,
      state: 'imported',
      name: 'banner-promocao.jpg',
      message:
        '"banner-promocao.jpg" mudou no Google Drive desde a última importação e entrou na biblioteca como uma mídia nova. Troque a mídia nos posts que usam a versão anterior e peça a aprovação outra vez.',
      assetUlid: fresh?.ulid,
    });
    expect(await getStorage().stat(fresh?.localThumbPath ?? '')).not.toBeNull();

    // De novo, sem outra alteração no Drive depois da versão nova: devolve a nova, sem baixar.
    ({ statuses, job } = await requestOne(ctx, google.ulid));
    mockGoogleFile({
      ...(fixture('google/file.json') as object),
      size: String(after.length),
      modifiedTime: new Date((fresh?.createdAt.getTime() ?? 0) - 1000).toISOString(),
    });
    expect(await runCloudImport(job as CloudImportJob)).toBe('already');
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
      state: 'already',
      assetUlid: fresh?.ulid,
    });
    expect(await getDb().select({ id: mediaAssets.id }).from(mediaAssets)).toHaveLength(2);
    http.assertDone();
  });

  it('só os metadados mudaram no provedor (mesmo conteúdo): baixa, confere o SHA-256 logo depois do download e devolve o existente, sem ler o arquivo nem gerar derivado (MIDIA-085)', async () => {
    const { client, google, ctx } = await setup();
    const content = await jpeg(280, 280);
    vi.mocked(detectMime).mockClear();
    vi.mocked(renderDerivatives).mockClear();
    const existing = await cloudAsset(google, GOOGLE_FILE_ID, {
      filename: 'banner-promocao.jpg',
      checksum: createHash('sha256').update(content).digest('hex'),
      createdAt: new Date('2026-09-01T12:00:00Z'),
    });
    const derivatives = path.join(storage.root(), 'clients', String(client.id), 'derivados');
    const listDerivatives = () => (existsSync(derivatives) ? readdirSync(derivatives).sort() : []);
    const before = listDerivatives();
    const { statuses, job } = await requestOne(ctx, google.ulid);
    mockGoogleFile();
    mockGoogleDownload(content);
    expect(await runCloudImport(job as CloudImportJob)).toBe('already');
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
      state: 'already',
      assetUlid: existing.ulid,
    });
    expect(listDerivatives()).toEqual(before);
    // O conteúdo igual ao da mídia vinculada não passa de novo pela leitura (MIME, dimensões,
    // quadro do vídeo) nem pelos derivados: a comparação vem logo depois do download.
    expect(detectMime).not.toHaveBeenCalled();
    expect(renderDerivatives).not.toHaveBeenCalled();
    expect(await getDb().select({ id: mediaAssets.id }).from(mediaAssets)).toHaveLength(1);
    expect(tempFiles()).toEqual([]);
    http.assertDone();
  });

  it('pasta, PDF e arquivo acima de 100 MB são recusados antes de baixar; tamanho desconhecido segue (MIDIA-086, MIDIA-146 a MIDIA-148)', async () => {
    const { google, ctx } = await setup();
    const cases: Array<[Record<string, unknown>, string]> = [
      [
        { id: GOOGLE_FILE_ID, name: 'Fotos', mimeType: 'application/vnd.google-apps.folder' },
        '"Fotos" é uma pasta. Abra-a e escolha um arquivo de imagem ou vídeo.',
      ],
      [
        fixture('google/file_pdf.json') as Record<string, unknown>,
        '"contrato.pdf" não é imagem nem vídeo (application/pdf). Só JPEG, PNG, WebP, GIF, MP4 e MOV entram na biblioteca.',
      ],
      [
        {
          id: GOOGLE_FILE_ID,
          name: 'filme.mp4',
          mimeType: 'video/mp4',
          size: String(300 * 1_048_576),
        },
        '"filme.mp4" tem 300,0 MB; o limite para publicar no Instagram é 100 MB. Reduza o arquivo no Google Drive e tente de novo.',
      ],
    ];
    for (const [metadata, message] of cases) {
      const { statuses, job } = await requestOne(ctx, google.ulid);
      mockGoogleFile({ ...metadata, id: GOOGLE_FILE_ID });
      expect(await runCloudImport(job as CloudImportJob)).toBe('failed');
      const [status] = await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] });
      expect(status).toMatchObject({ state: 'failed', message });
    }
    // Nenhum download aconteceu.
    expect(http.calls().filter((call) => call.fullUrl.includes('alt=media'))).toHaveLength(0);
    expect(await getDb().select().from(mediaAssets)).toEqual([]);
    expect(tempFiles()).toEqual([]);
  });

  it('o tipo real manda: PDF com nome .jpg e texto puro são recusados pelo conteúdo (MIDIA-406)', async () => {
    const { google, ctx } = await setup();
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n%%EOF\n');
    const cases: Array<[Buffer, string]> = [
      [
        pdf,
        'O arquivo "banner-promocao.jpg" não é um tipo aceito (application/pdf). Escolha JPEG, PNG, WebP, GIF, MP4 ou MOV.',
      ],
      [
        Buffer.from('só texto, sem assinatura de imagem'),
        'O arquivo "banner-promocao.jpg" não é um tipo aceito (desconhecido). Escolha JPEG, PNG, WebP, GIF, MP4 ou MOV.',
      ],
    ];
    for (const [content, message] of cases) {
      const { statuses, job } = await requestOne(ctx, google.ulid);
      mockGoogleFile();
      mockGoogleDownload(content);
      expect(await runCloudImport(job as CloudImportJob)).toBe('failed');
      expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
        state: 'failed',
        name: 'banner-promocao.jpg',
        message,
      });
    }
    expect(await getDb().select().from(mediaAssets)).toEqual([]);
    expect(tempFiles()).toEqual([]);
  });

  it('arquivo que sumiu no provedor e download maior que o informado falham com a mensagem acionável (MIDIA-150, MIDIA-153, MIDIA-257)', async () => {
    const { google, ctx } = await setup();
    let { statuses, job } = await requestOne(ctx, google.ulid);
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, {
        query: { fields: FILE_FIELDS },
      })
      .replyFixture('google/file_not_found.json', { status: 404 });
    expect(await runCloudImport(job as CloudImportJob)).toBe('failed');
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
      state: 'failed',
      message:
        'O arquivo não existe mais no Google Drive ou o acesso a ele foi removido. Escolha o arquivo de novo.',
    });

    ({ statuses, job } = await requestOne(ctx, google.ulid));
    mockGoogleFile({ ...(fixture('google/file.json') as object), size: '1000' });
    // O provedor disse 1 KB, mas o corpo passa de 100 MB: o teto vale no tamanho real.
    const big = Buffer.alloc(100 * 1_048_576 + 10, 0xff);
    mockGoogleDownload(big);
    expect(await runCloudImport(job as CloudImportJob)).toBe('failed');
    // O corte acontece logo depois de 100 MB: a mensagem diz "mais de 100 MB", não o parcial.
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
      state: 'failed',
      message:
        '"banner-promocao.jpg" tem mais de 100 MB; o limite para publicar no Instagram é 100 MB. Reduza o arquivo no Google Drive e tente de novo.',
    });
    expect(tempFiles()).toEqual([]);
  });

  it('duplicata por checksum no cliente devolve a mídia existente e apaga os derivados gerados (MIDIA-087, MIDIA-258)', async () => {
    const { client, google, ctx } = await setup();
    const content = await jpeg(300, 300);
    const uploaded = await createMediaAsset({
      clientId: client.id,
      filename: 'enviado.jpg',
      checksum: createHash('sha256').update(content).digest('hex'),
    });
    const derivatives = path.join(storage.root(), 'clients', String(client.id), 'derivados');
    const listDerivatives = () => (existsSync(derivatives) ? readdirSync(derivatives).sort() : []);
    const before = listDerivatives();
    const { statuses, job } = await requestOne(ctx, google.ulid);
    mockGoogleFile();
    mockGoogleDownload(content);
    expect(await runCloudImport(job as CloudImportJob)).toBe('already');
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toEqual({
      id: statuses[0]?.id,
      state: 'already',
      name: 'enviado.jpg',
      message: '"enviado.jpg" já estava na biblioteca; nada foi importado de novo.',
      assetUlid: uploaded.ulid,
    });
    expect(await getDb().select({ id: mediaAssets.id }).from(mediaAssets)).toHaveLength(1);
    expect(listDerivatives()).toEqual(before);
  });

  it('falha ao gravar a situação depois do commit não apaga os derivados da mídia criada; o job termina "imported" com log', async () => {
    const { google, ctx } = await setup();
    const { statuses, job } = await requestOne(ctx, google.ulid);
    mockGoogleFile();
    mockGoogleDownload(await jpeg(260, 260));
    const redis = getRedis();
    const original = redis.set.bind(redis);
    const spy = vi
      .spyOn(redis, 'set')
      .mockImplementation(((...args: Parameters<typeof redis.set>) =>
        String(args[1]).includes('"imported"')
          ? Promise.reject(new Error('Redis caiu'))
          : original(...args)) as typeof redis.set);
    const log = captureLogger();
    try {
      expect(await runCloudImport(job as CloudImportJob, { logger: log.logger })).toBe('imported');
    } finally {
      spy.mockRestore();
    }
    const [asset] = await getDb().select().from(mediaAssets);
    expect(asset?.processingStatus).toBe(MediaProcessingStatus.Ready);
    expect(await getStorage().stat(asset?.localThumbPath ?? '')).not.toBeNull();
    expect(await getStorage().stat(asset?.localPreviewPath ?? '')).not.toBeNull();
    expect(log.withMessage('Nuvem: mídia importada, mas a situação não foi gravada')).toEqual([
      expect.objectContaining({ level: 'warn', asset_id: asset?.id }),
    ]);
    // A tela continua consultando: a situação ficou "pendente" (a tela avisa quando demora).
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
      state: 'pending',
    });
    expect(tempFiles()).toEqual([]);
  });

  it('token vencido é renovado antes do download; renovação recusada falha, marca expired e avisa o gestor uma vez (MIDIA-069, MIDIA-071, MIDIA-151)', async () => {
    const { client, user, ctx } = await setup();
    const google = await createCloudConnection({
      clientId: client.id,
      userId: user.id,
      state: 'expiredToken',
      accessToken: 'ya29.vencido',
      refreshToken: GOOGLE_REFRESH,
    });
    let { statuses, job } = await requestOne(ctx, google.ulid);
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token_refreshed.json');
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, {
        query: { fields: FILE_FIELDS },
        headers: { authorization: `Bearer ${GOOGLE_RENEWED}` },
      })
      .replyFixture('google/file.json');
    mockGoogleDownload(await jpeg(200, 200), 1, GOOGLE_RENEWED);
    expect(await runCloudImport(job as CloudImportJob)).toBe('imported');
    http.assertDone();

    await getDb()
      .update(cloudConnections)
      .set({ tokenExpiresAt: new Date(Date.now() - 60_000) })
      .where(eq(cloudConnections.id, google.id));
    ({ statuses, job } = await requestOne(ctx, google.ulid, 'outroArquivo'));
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/invalid_grant.json', { status: 400 });
    expect(await runCloudImport(job as CloudImportJob)).toBe('failed');
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
      state: 'failed',
      message:
        'O Google Drive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.',
    });
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, google.id));
    expect(row?.status).toBe(ConnectionStatus.Expired);
    expect(mailsTo(user.email).map((mail) => mail.subject)).toEqual([
      'Reconecte o Google Drive de Padaria Central',
    ]);
    // Conexão a refazer: o pedido seguinte é recusado com a instrução, sem enfileirar.
    await expect(
      requestCloudImport(ctx, { connectionUlid: google.ulid, folderUlid: null, fileIds: ['x'] }),
    ).rejects.toMatchObject({
      name: 'ValidationError',
      fieldErrors: {
        cloud: [
          'A conexão com o Google Drive precisa ser refeita antes de importar arquivos. Clique em "Reconectar" na página do cliente.',
        ],
      },
    });
  });

  it('401 nos metadados com o token guardado ainda válido: a renovação recusada falha o import com a instrução, marca expired e avisa uma vez (MIDIA-262, MIDIA-151)', async () => {
    const { user, google, ctx } = await setup();
    const { statuses, job } = await requestOne(ctx, google.ulid);
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, {
        query: { fields: FILE_FIELDS },
        headers: { authorization: `Bearer ${GOOGLE_ACCESS}` },
      })
      .replyJson({ error: { code: 401, status: 'UNAUTHENTICATED' } }, { status: 401 });
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/invalid_grant.json', { status: 400 });
    expect(await runCloudImport(job as CloudImportJob)).toBe('failed');
    const message =
      'O Google Drive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.';
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
      state: 'failed',
      message,
    });
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, google.id));
    expect(row).toMatchObject({ status: ConnectionStatus.Expired, lastError: message });
    expect(mailsTo(user.email).map((mail) => mail.subject)).toEqual([
      'Reconecte o Google Drive de Padaria Central',
    ]);
    expect(await getDb().select({ id: mediaAssets.id }).from(mediaAssets)).toHaveLength(0);
    http.assertDone();
  });

  it('401/403 da URL pré-assinada do OneDrive (salto sem o nosso Authorization): o import falha sem renovar, sem marcar a conexão nem mandar aviso (M20)', async () => {
    const { client, user, ctx } = await setup();
    const onedrive = await createCloudConnection({
      clientId: client.id,
      userId: user.id,
      state: 'onedrive',
      accessToken: MS_ACCESS,
    });
    for (const status of [401, 403]) {
      const itemId = `01PREASSINADA${status}000000000000000000`;
      const { statuses, job } = await requestOne(ctx, onedrive.ulid, itemId);
      http
        .on('GET', `${GRAPH}/me/drive/items/${itemId}`, {
          headers: { authorization: `Bearer ${MS_ACCESS}` },
        })
        .replyJson({
          id: itemId,
          name: `vitrine-${status}.jpg`,
          size: 2048,
          file: { mimeType: 'image/jpeg' },
        });
      http.on('GET', `${GRAPH}/me/drive/items/${itemId}/content`).reply('', {
        status: 302,
        headers: { location: `https://cdn.sharepoint.example/d?tempauth=x${status}` },
      });
      http
        .on('GET', 'https://cdn.sharepoint.example/d', { query: { tempauth: `x${status}` } })
        .replyJson(
          { error: { code: 'InvalidAuthenticationToken', message: 'tempauth expirado' } },
          { status },
        );
      expect(await runCloudImport(job as CloudImportJob)).toBe('failed');
      expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
        state: 'failed',
        message:
          'O OneDrive recusou o link temporário de download do arquivo. Tente de novo em alguns minutos; a conexão continua valendo.',
      });
    }
    // Nenhuma renovação forçada (nada registrado para o token da Microsoft) e a conexão intacta.
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, onedrive.id));
    expect(row).toMatchObject({ status: ConnectionStatus.Connected, lastError: null });
    expect(decryptSecret(row?.accessToken ?? '')).toBe(MS_ACCESS);
    expect(mailsTo(user.email)).toEqual([]);
    expect(await getDb().select().from(notifications)).toHaveLength(0);
    http.assertDone();
  });

  it('pasta temporária sem gravação: o import falha com a mensagem própria (STORAGE_PATH/tmp, sem MEDIA_BRIDGE_PATH), registra o erro técnico e não baixa nada (MIDIA-352)', async () => {
    const { google, ctx } = await setup();
    const tmp = path.join(storage.root(), 'tmp');
    rmSync(tmp, { recursive: true, force: true });
    // Um arquivo no lugar da pasta: o mkdir falha como numa pasta sem permissão de gravação.
    writeFileSync(tmp, 'não é pasta');
    try {
      const { statuses, job } = await requestOne(ctx, google.ulid);
      mockGoogleFile();
      const log = captureLogger();
      expect(await runCloudImport(job as CloudImportJob, { logger: log.logger })).toBe('failed');
      expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toEqual({
        id: statuses[0]?.id,
        state: 'failed',
        name: 'banner-promocao.jpg',
        message:
          'Não foi possível gravar o arquivo baixado em STORAGE_PATH/tmp. Verifique se a pasta existe e aceita gravação, e tente de novo.',
      });
      expect(log.withMessage('Nuvem: não foi possível criar o temporário do import')).toEqual([
        expect.objectContaining({ level: 'error' }),
      ]);
      expect(http.calls().filter((call) => call.fullUrl.includes('alt=media'))).toHaveLength(0);
      expect(await getDb().select({ id: mediaAssets.id }).from(mediaAssets)).toHaveLength(0);
      http.assertDone();
    } finally {
      rmSync(tmp, { force: true });
    }
  });

  it('dois imports do mesmo arquivo ao mesmo tempo criam uma mídia só (MIDIA-399)', async () => {
    const { google, ctx } = await setup();
    const first = await requestOne(ctx, google.ulid);
    const second = await requestOne(ctx, google.ulid);
    const content = await jpeg(320, 320);
    mockGoogleFile(undefined, 2);
    mockGoogleDownload(content, 2);
    const outcomes = await Promise.all([
      runCloudImport(first.job as CloudImportJob),
      runCloudImport(second.job as CloudImportJob),
    ]);
    expect(outcomes.sort()).toEqual(['already', 'imported']);
    const assets = await getDb().select().from(mediaAssets);
    expect(assets).toHaveLength(1);
    const statuses = await cloudImportStatuses(ctx, {
      ids: [first.statuses[0]?.id, second.statuses[0]?.id],
    });
    expect(
      statuses.map((status) =>
        status.state === 'imported' || status.state === 'already' ? status.assetUlid : null,
      ),
    ).toEqual([assets[0]?.ulid, assets[0]?.ulid]);
  });

  it('nome com mais de 255 caracteres é recusado com a instrução (MIDIA-401)', async () => {
    const { google, ctx } = await setup();
    const { statuses, job } = await requestOne(ctx, google.ulid);
    mockGoogleFile({ ...(fixture('google/file.json') as object), name: `${'a'.repeat(260)}.jpg` });
    expect(await runCloudImport(job as CloudImportJob)).toBe('failed');
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
      state: 'failed',
      message:
        'O nome do arquivo tem mais de 255 caracteres. Renomeie o arquivo no provedor e importe de novo.',
    });
  });

  it('tenancy e entrada: conexão de outro cliente 403, aprovador 403, pasta de outro cliente 404, nada escolhido, mais de 20 e NUL recusados (MIDIA-090, MIDIA-339)', async () => {
    const { client, google, ctx } = await setup();
    const foreign = await createCloudConnection({});
    await expect(
      requestCloudImport(ctx, { connectionUlid: foreign.ulid, folderUlid: null, fileIds: ['a'] }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const viewer = await setup(RoleName.ClientViewer);
    await expect(
      requestCloudImport(viewer.ctx, {
        connectionUlid: viewer.google.ulid,
        folderUlid: null,
        fileIds: ['a'],
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const otherClient = await setup();
    const { folder: foreignFolder } = await createMediaFolder(otherClient.ctx, {
      clientUlid: otherClient.client.ulid,
      parentUlid: null,
      name: 'Alheia',
    });
    await expect(
      requestCloudImport(await contextFor(await createUser({ role: RoleName.Owner })), {
        connectionUlid: google.ulid,
        folderUlid: foreignFolder.ulid,
        fileIds: ['a'],
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    for (const [fileIds, message] of [
      [[], 'Escolha ao menos um arquivo para importar.'],
      [Array.from({ length: 21 }, (_, i) => `f${i}`), 'Escolha no máximo 20 arquivos por vez.'],
      // Id vazio, acima de 200 caracteres ou com controle: mensagem em pt-BR que diz o que
      // fazer, nunca o texto padrão do Zod em inglês (M21).
      [['abc\u0000'], CLOUD_MESSAGES.fileIdInvalid],
      [[''], CLOUD_MESSAGES.fileIdInvalid],
      [['x'.repeat(201)], CLOUD_MESSAGES.fileIdInvalid],
    ] as Array<[string[], string]>) {
      await expect(
        requestCloudImport(ctx, { connectionUlid: google.ulid, folderUlid: null, fileIds }),
      ).rejects.toMatchObject({ fieldErrors: { cloud: [message] } });
    }
    expect(client.id).toBeGreaterThan(0);
    expect(await getQueue(QueueName.Default).getJobCounts('waiting')).toEqual({ waiting: 0 });
    expect(http.calls()).toHaveLength(0);
  });

  it('conexão desfeita entre o pedido e o job: o job falha com a instrução e não chama o provedor (MIDIA-143)', async () => {
    const { google, ctx } = await setup();
    const { statuses, job } = await requestOne(ctx, google.ulid);
    await getDb()
      .update(cloudConnections)
      .set({ status: ConnectionStatus.Revoked, accessToken: null, refreshToken: null })
      .where(eq(cloudConnections.id, google.id));
    expect(await runCloudImport(job as CloudImportJob)).toBe('failed');
    expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
      message:
        'A conexão com o Google Drive precisa ser refeita antes de importar arquivos. Clique em "Reconectar" na página do cliente.',
    });
    expect(http.calls()).toHaveLength(0);
  });

  describe.skipIf(skipVideoTests())('vídeo (ffmpeg no worker)', () => {
    beforeAll(requireFfmpeg);

    it('OneDrive: vídeo baixado pelo 302 sem o token, com duração, miniatura do quadro de capa e preview (MIDIA-084, MIDIA-235, MIDIA-245)', async () => {
      const { client, user, ctx } = await setup();
      const onedrive = await createCloudConnection({
        clientId: client.id,
        userId: user.id,
        state: 'onedrive',
        accessToken: MS_ACCESS,
      });
      const video = readFileSync(makeVideo(scratch, { seconds: 1.5, width: 320, height: 240 }));
      const itemId = '01REELSDOCLIENTE00000000000000000';
      const { statuses, job } = await requestOne(ctx, onedrive.ulid, itemId);
      http
        .on('GET', `${GRAPH}/me/drive/items/${itemId}`, {
          headers: { authorization: `Bearer ${MS_ACCESS}` },
        })
        .replyJson({
          id: itemId,
          name: 'reels-paes.mp4',
          size: video.length,
          file: { mimeType: 'video/mp4' },
        });
      http.on('GET', `${GRAPH}/me/drive/items/${itemId}/content`).reply('', {
        status: 302,
        headers: { location: 'https://cdn.sharepoint.example/v?sig=1' },
      });
      let authorization: string | undefined = 'não chamado';
      http
        .on('GET', 'https://cdn.sharepoint.example/v', {
          headers: {
            authorization: (value: string) => {
              authorization = value;
              return true;
            },
          } as never,
        })
        .reply(video);
      expect(await runCloudImport(job as CloudImportJob)).toBe('imported');
      expect(authorization).toBeUndefined();
      const [asset] = await getDb().select().from(mediaAssets);
      expect(asset).toMatchObject({
        source: MediaSource.OneDrive,
        externalFileId: itemId,
        mimeType: 'video/mp4',
        width: 320,
        height: 240,
        localPath: null,
        processingStatus: MediaProcessingStatus.Ready,
      });
      expect(asset?.durationMs).toBeGreaterThanOrEqual(1400);
      expect(await getStorage().stat(asset?.localThumbPath ?? '')).not.toBeNull();
      expect(await getStorage().stat(asset?.localPreviewPath ?? '')).not.toBeNull();
      expect((await cloudImportStatuses(ctx, { ids: [statuses[0]?.id] }))[0]).toMatchObject({
        state: 'imported',
        message: '"reels-paes.mp4" entrou na biblioteca.',
      });
      expect(tempFiles()).toEqual([]);
    });
  });
});
