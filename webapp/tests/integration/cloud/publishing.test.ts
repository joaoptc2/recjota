import { createHash } from 'node:crypto';
import { readFileSync, utimesSync } from 'node:fs';
import { desc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { cloudConnections, mediaAssets, NotificationType } from '@/server/db/schema';
import { getQueue, JobName, QueueName } from '@/server/jobs/queues';
import { resetEnvCache } from '@/server/lib/env';
import {
  type CloudImportJob,
  requestCloudImport,
  runCloudImport,
} from '@/server/modules/cloud/import';
import { cloudPublishPreparer } from '@/server/modules/cloud/publish-source';
import { publicMediaResponse } from '@/server/modules/media/public-media-response';
import { cloudPublishTempRelative, issuePublicMediaUrl } from '@/server/modules/media/public-url';
import type { MediaAssetRow } from '@/server/modules/media/queries';
import { dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import {
  runCheckContainerStatus,
  runCreateContainer,
  runPublishContainer,
} from '@/server/modules/publishing/engine';
import { getStorage } from '@/server/storage';
import { ConnectionStatus, PostStatus } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import {
  cloudAsset,
  GOOGLE_ACCESS,
  GOOGLE_API,
  GOOGLE_FILE_ID,
  GOOGLE_REFRESH,
  GOOGLE_RENEWED,
  GOOGLE_TOKEN_URL,
  MS_ACCESS,
  GRAPH as MS_GRAPH,
  MS_RENEWED,
  MS_TOKEN_URL,
  ONEDRIVE_ITEM_ID,
  stubCloudEnv,
} from '../../helpers/cloud';
import { resetDb, resetRedis } from '../../helpers/db';
import { attachMediaToPost, createCloudConnection } from '../../helpers/factories';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { jpeg, setupTemporaryStorage } from '../../helpers/media';
import {
  APP_SECRET,
  callsTo,
  engineHarness,
  formOf,
  type Harness,
  logsOf,
  mockCreateContainer,
  mockPermalink,
  mockPublish,
  mockQuota,
  mockStatus,
  notificationsOf,
  postRow,
  publishablePost,
} from '../../helpers/publishing';

// CloudMediaPublishingTest e CloudSourceReader (MIDIA-109 a MIDIA-111, MIDIA-173 a MIDIA-175,
// MIDIA-267, MIDIA-268, MIDIA-323, MIDIA-324, MIDIA-326, MIDIA-353, MIDIA-378, MIDIA-400;
// INSTAGRAM-326 a INSTAGRAM-330): publicação de mídia importada da nuvem pela ponte do passo
// C2, contra Postgres, Redis e disco reais, com o fetch interceptado.

const storage = setupTemporaryStorage('rj-cloud-publish-');
// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const NOW = new Date('2026-12-10T12:00:00Z');
const plus = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

let http: FetchMock;
let harness: Harness;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  stubCloudEnv();
  vi.stubEnv('IG_APP_SECRET', APP_SECRET);
  resetEnvCache();
  http = mockFetch();
  harness = engineHarness();
});

afterEach(async () => {
  await http.restore();
  vi.unstubAllEnvs();
  process.env.STORAGE_PATH = storage.root();
  resetEnvCache();
});

const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');

/** Post aprovado com uma imagem importada do Google Drive (sem original no servidor). */
async function cloudPost(options: { content: Buffer; connection?: 'google' | 'onedrive' }) {
  const setup = await publishablePost({ now: NOW, kinds: [], clientName: 'Padaria Central' });
  const onedrive = options.connection === 'onedrive';
  const connection = await createCloudConnection({
    clientId: setup.client.id,
    userId: setup.gestor.id,
    ...(onedrive
      ? { state: 'onedrive' as const, accessToken: MS_ACCESS }
      : { accessToken: GOOGLE_ACCESS, refreshToken: GOOGLE_REFRESH }),
    accountEmail: 'maria@padariacentral.com.br',
  });
  const asset = await cloudAsset(connection, onedrive ? ONEDRIVE_ITEM_ID : GOOGLE_FILE_ID, {
    filename: onedrive ? 'vitrine.jpg' : 'banner-promocao.jpg',
    mimeType: 'image/jpeg',
    checksum: sha256(options.content),
    sizeBytes: options.content.length,
  });
  await attachMediaToPost(setup.post, asset, { position: 0 });
  return { ...setup, connection, asset };
}

function mockGoogleDownload(content: Buffer, times = 1) {
  http
    .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, {
      query: { alt: 'media' },
      headers: { authorization: `Bearer ${GOOGLE_ACCESS}` },
    })
    .reply(content, { times });
}

function googleDownloads() {
  return http.calls().filter((call) => call.fullUrl.includes('alt=media'));
}

describe('publicação com mídia da nuvem', () => {
  it('Google Drive: baixa o original uma vez para STORAGE_PATH/tmp, a Meta recebe a /m/ .jpg, publica e o temporário sai depois (MIDIA-109, INSTAGRAM-326, INSTAGRAM-327)', async () => {
    const content = await jpeg(400, 500);
    const setup = await cloudPost({ content });
    const external = setup.account.externalId;
    mockQuota(http, external);
    mockGoogleDownload(content);
    mockCreateContainer(http, external);
    const created = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(created.outcome).toBe('container_created');
    const params = formOf(callsTo(http, 'POST', `/${external}/media`)[0]?.body);
    expect(params.image_url).toMatch(
      /^http:\/\/localhost:3000\/m\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.jpg$/,
    );
    expect(googleDownloads()).toHaveLength(1);
    const temp = cloudPublishTempRelative(setup.asset.ulid);
    expect(readFileSync(getStorage().absolutePath(temp))).toEqual(content);

    mockStatus(http, '17889455560051444', 'container_status_finished');
    await runCheckContainerStatus({ postId: setup.post.id, version: 1 }, harness.deps(plus(60)));
    mockPublish(http, external);
    mockPermalink(http);
    await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(plus(60)));
    expect((await postRow(setup.post.id)).status).toBe(PostStatus.Published);
    // O release da ponte apaga o temporário (no Laravel ficava até o expurgo, MIDIA-268).
    expect(await getStorage().stat(temp)).toBeNull();
    expect(googleDownloads()).toHaveLength(1);
    http.assertDone();

    const logs = JSON.stringify(await logsOf(setup.post.id));
    for (const secret of [GOOGLE_ACCESS, GOOGLE_REFRESH]) {
      expect(logs).not.toContain(secret);
      expect(harness.log.text()).not.toContain(secret);
    }
  });

  it('OneDrive: a reexecução reaproveita o download recente; depois de 2 h baixa de novo, renovando o token vencido; a /m/ serve o temporário (MIDIA-110, MIDIA-323, MIDIA-378)', async () => {
    const content = await jpeg(300, 300);
    const setup = await cloudPost({ content, connection: 'onedrive' });
    const asset = setup.asset as MediaAssetRow;
    http
      .on('GET', `${MS_GRAPH}/me/drive/items/${ONEDRIVE_ITEM_ID}/content`, {
        headers: { authorization: `Bearer ${MS_ACCESS}` },
      })
      .reply(content);
    const now = new Date();
    const first = await issuePublicMediaUrl(asset, { now, cloud: cloudPublishPreparer() });
    const again = await issuePublicMediaUrl(asset, { now, cloud: cloudPublishPreparer() });
    expect(again.url).toBe(first.url);
    expect(first.mime).toBe('image/jpeg');
    expect(http.calls()).toHaveLength(1);

    const token = first.url.slice(first.url.lastIndexOf('/') + 1);
    const served = await publicMediaResponse(token, 'GET', null);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await served.arrayBuffer())).toEqual(content);

    // Temporário velho (mais de 2 h) e token vencido: renova e baixa de novo.
    const temp = getStorage().absolutePath(cloudPublishTempRelative(asset.ulid));
    const old = new Date(now.getTime() - 3 * 3_600_000);
    utimesSync(temp, old, old);
    await getDb()
      .update(cloudConnections)
      .set({ tokenExpiresAt: new Date(now.getTime() - 60_000) })
      .where(eq(cloudConnections.id, setup.connection.id));
    http.on('POST', MS_TOKEN_URL).replyFixture('microsoft/token_refreshed.json');
    http
      .on('GET', `${MS_GRAPH}/me/drive/items/${ONEDRIVE_ITEM_ID}/content`, {
        headers: { authorization: `Bearer ${MS_RENEWED}` },
      })
      .reply(content);
    await issuePublicMediaUrl(asset, { now, cloud: cloudPublishPreparer() });
    expect(http.calls()).toHaveLength(3);
    http.assertDone();
  });

  it('conexão expirada e arquivo apagado no Drive falham de vez sem container, com a mensagem acionável (MIDIA-111, MIDIA-174, MIDIA-175, MIDIA-324)', async () => {
    const content = await jpeg(200, 200);
    const gone = await cloudPost({ content });
    mockQuota(http, gone.account.externalId);
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, { query: { alt: 'media' } })
      .replyFixture('google/file_not_found.json', { status: 404 });
    const log = captureLogger();
    await runCreateContainer(
      { postId: gone.post.id, version: 1 },
      harness.deps(NOW, { logger: log.logger }),
    );
    let row = await postRow(gone.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.lastError).toBe(
      'Não foi possível baixar "banner-promocao.jpg" do Google Drive: O arquivo não existe mais no Google Drive ou o acesso a ele foi removido. Escolha o arquivo de novo.',
    );
    expect(callsTo(http, 'POST', `/${gone.account.externalId}/media`)).toHaveLength(0);
    expect(await getStorage().stat(cloudPublishTempRelative(gone.asset.ulid))).toBeNull();

    // O aviso técnico vai para o log do módulo, mascarado (sem token nem URL assinada).
    const direct = captureLogger();
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, { query: { alt: 'media' } })
      .replyFixture('google/file_not_found.json', { status: 404 });
    await expect(
      issuePublicMediaUrl(gone.asset as MediaAssetRow, {
        cloud: cloudPublishPreparer({ logger: direct.logger }),
      }),
    ).rejects.toThrow('Não foi possível baixar');
    expect(direct.withMessage('Ponte: download da nuvem falhou')).toEqual([
      expect.objectContaining({ level: 'warn', provedor: 'google_drive', asset_id: gone.asset.id }),
    ]);
    expect(direct.text()).not.toContain(GOOGLE_ACCESS);

    const expired = await cloudPost({ content });
    await getDb()
      .update(cloudConnections)
      .set({
        status: ConnectionStatus.Expired,
        lastError:
          'O Google Drive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.',
      })
      .where(eq(cloudConnections.id, expired.connection.id));
    mockQuota(http, expired.account.externalId);
    const before = http.calls().length;
    await runCreateContainer({ postId: expired.post.id, version: 1 }, harness.deps(NOW));
    row = await postRow(expired.post.id);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.lastError).toBe(
      'A mídia "banner-promocao.jpg" está no Google Drive (maria@padariacentral.com.br), mas essa conexão precisa ser refeita: O Google Drive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.',
    );
    // Só a cota foi consultada: nada de download nem container.
    expect(
      http
        .calls()
        .slice(before)
        .map((call) => new URL(call.fullUrl).host),
    ).toEqual(['graph.instagram.com']);
    for (const secret of [GOOGLE_ACCESS, GOOGLE_REFRESH]) {
      expect(log.text()).not.toContain(secret);
      expect(JSON.stringify(await logsOf(gone.post.id))).not.toContain(secret);
    }
  });

  it('instabilidade do Drive ao baixar (5xx, rede na renovação do token) entra no retry de negócio sem aviso; com o Drive de volta, publica (MIDIA-267)', async () => {
    const content = await jpeg(200, 200);
    const setup = await cloudPost({ content });
    const external = setup.account.externalId;
    mockQuota(http, external);
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, { query: { alt: 'media' } })
      .replyJson({ error: { code: 503, message: 'Backend Error' } }, { status: 503 });
    const first = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(first.outcome).toBe('failed:container');
    let row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: false,
      publishAttempts: 1,
      lastError:
        'Não foi possível baixar "banner-promocao.jpg" do Google Drive: O Google Drive está instável no momento. Tente de novo em alguns minutos.',
    });
    // Backoff de negócio (1 min), sem o aviso "Post não publicado" da falha definitiva.
    expect(row.nextAttemptAt?.toISOString()).toBe(plus(60).toISOString());
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(0);
    expect(callsTo(http, 'POST', `/${external}/media`)).toHaveLength(0);
    expect(await getStorage().stat(cloudPublishTempRelative(setup.asset.ulid))).toBeNull();

    // Segunda tentativa: token vencido e a renovação sem rede — continua transitória.
    await getDb()
      .update(cloudConnections)
      .set({ tokenExpiresAt: new Date(Date.now() - 60_000) })
      .where(eq(cloudConnections.id, setup.connection.id));
    http.on('POST', GOOGLE_TOKEN_URL).replyWithError(new Error('ECONNRESET'));
    const queued: unknown[] = [];
    await dispatchDuePosts({
      now: plus(60),
      logger: harness.log.logger,
      enqueue: async (items) => {
        queued.push(...items);
      },
    });
    expect(queued).toHaveLength(1);
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(plus(60)));
    row = await postRow(setup.post.id);
    expect(row).toMatchObject({ lastErrorIsPermanent: false, publishAttempts: 2 });
    expect(row.lastError).toBe(
      'Não foi possível baixar "banner-promocao.jpg" do Google Drive: Não foi possível falar com o Google Drive agora. Verifique a conexão e tente de novo em alguns minutos.',
    );
    expect(row.nextAttemptAt?.toISOString()).toBe(plus(60 + 300).toISOString());
    const [connection] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, setup.connection.id));
    expect(connection?.status).toBe(ConnectionStatus.Connected);

    // O Drive voltou: a terceira tentativa baixa, cria o container e segue.
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token_refreshed.json');
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, {
        query: { alt: 'media' },
        headers: { authorization: `Bearer ${GOOGLE_RENEWED}` },
      })
      .reply(content);
    mockCreateContainer(http, external);
    await dispatchDuePosts({
      now: plus(360),
      logger: harness.log.logger,
      enqueue: async () => undefined,
    });
    const third = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(plus(360)),
    );
    expect(third.outcome).toBe('container_created');
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(0);
    http.assertDone();
  });

  it('limite de uso da Google em 403 (userRateLimitExceeded) ao baixar entra no retry de negócio, com a mensagem do limite (MIDIA-357, MIDIA-267)', async () => {
    const content = await jpeg(200, 200);
    const setup = await cloudPost({ content });
    mockQuota(http, setup.account.externalId);
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, { query: { alt: 'media' } })
      .replyJson(
        {
          error: {
            code: 403,
            message: 'User Rate Limit Exceeded',
            status: 'PERMISSION_DENIED',
            errors: [
              {
                domain: 'usageLimits',
                reason: 'userRateLimitExceeded',
                message: 'User Rate Limit Exceeded',
              },
            ],
          },
        },
        { status: 403 },
      );
    const result = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('failed:container');
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: false,
      publishAttempts: 1,
      lastError:
        'Não foi possível baixar "banner-promocao.jpg" do Google Drive: O Google Drive limitou temporariamente as chamadas. Aguarde alguns minutos e tente de novo.',
    });
    expect(row.nextAttemptAt?.toISOString()).toBe(plus(60).toISOString());
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(0);
    const [connection] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, setup.connection.id));
    expect(connection?.status).toBe(ConnectionStatus.Connected);
    http.assertDone();
  });

  it('401 no download com o token guardado ainda válido: a renovação recusada falha o post de vez com "Reconectar", marca a conexão como expirada e avisa o gestor uma vez (MIDIA-262, MIDIA-175)', async () => {
    const content = await jpeg(200, 200);
    const setup = await cloudPost({ content });
    mockQuota(http, setup.account.externalId);
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, {
        query: { alt: 'media' },
        headers: { authorization: `Bearer ${GOOGLE_ACCESS}` },
      })
      .replyJson(
        { error: { code: 401, message: 'Invalid Credentials', status: 'UNAUTHENTICATED' } },
        { status: 401 },
      );
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/invalid_grant.json', { status: 400 });
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const lost =
      'O Google Drive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.';
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      lastError: `Não foi possível baixar "banner-promocao.jpg" do Google Drive: ${lost}`,
    });
    // A página do cliente passa a mostrar "Reconectar" (a conexão não fica "Conectada").
    const [connection] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, setup.connection.id));
    expect(connection).toMatchObject({ status: ConnectionStatus.Expired, lastError: lost });
    expect(await notificationsOf(NotificationType.CloudConnectionExpired)).toHaveLength(1);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    expect(await getStorage().stat(cloudPublishTempRelative(setup.asset.ulid))).toBeNull();
    http.assertDone();
  });

  it('401 da URL pré-assinada do OneDrive ao baixar para publicar entra no retry de negócio, sem renovar nem marcar a conexão (M20)', async () => {
    const content = await jpeg(200, 200);
    const setup = await cloudPost({ content, connection: 'onedrive' });
    mockQuota(http, setup.account.externalId);
    http
      .on('GET', `${MS_GRAPH}/me/drive/items/${ONEDRIVE_ITEM_ID}/content`, {
        headers: { authorization: `Bearer ${MS_ACCESS}` },
      })
      .reply('', {
        status: 302,
        headers: { location: 'https://cdn.sharepoint.example/d?tempauth=vencido' },
      });
    http
      .on('GET', 'https://cdn.sharepoint.example/d', { query: { tempauth: 'vencido' } })
      .replyJson(
        { error: { code: 'InvalidAuthenticationToken', message: 'tempauth expirado' } },
        { status: 401 },
      );
    const result = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('failed:container');
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: false,
      publishAttempts: 1,
      lastError:
        'Não foi possível baixar "vitrine.jpg" do OneDrive: O OneDrive recusou o link temporário de download do arquivo. Tente de novo em alguns minutos; a conexão continua valendo.',
    });
    expect(row.nextAttemptAt?.toISOString()).toBe(plus(60).toISOString());
    // Nenhuma renovação (nada registrado para o token da Microsoft), conexão intacta, sem aviso.
    const [connection] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, setup.connection.id));
    expect(connection).toMatchObject({ status: ConnectionStatus.Connected, lastError: null });
    expect(await notificationsOf(NotificationType.CloudConnectionExpired)).toHaveLength(0);
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(0);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    expect(await getStorage().stat(cloudPublishTempRelative(setup.asset.ulid))).toBeNull();
    http.assertDone();
  });

  it('mídia cuja conexão foi removida falha com a instrução de reconectar e importar de novo (MIDIA-173, MIDIA-326)', async () => {
    const content = await jpeg(200, 200);
    const setup = await cloudPost({ content });
    await getDb().delete(cloudConnections).where(eq(cloudConnections.id, setup.connection.id));
    mockQuota(http, setup.account.externalId);
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(setup.post.id);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.lastError).toBe(
      'A mídia "banner-promocao.jpg" veio do Google Drive, mas a conexão com essa conta não existe mais. Reconecte a nuvem na página do cliente e importe o arquivo de novo.',
    );
    expect(googleDownloads()).toHaveLength(0);
  });

  it('arquivo alterado no provedor depois do import (outro SHA-256) é recusado com a saída que funciona: escolher de novo cria a versão nova, que publica (MIDIA-400)', async () => {
    const before = await jpeg(200, 200);
    const setup = await cloudPost({ content: before });
    // Importado antes da última alteração no Drive (a fixture diz 2026-09-20).
    await getDb()
      .update(mediaAssets)
      .set({ createdAt: new Date('2026-09-01T12:00:00Z') })
      .where(eq(mediaAssets.id, setup.asset.id));
    const after = await jpeg(201, 200);
    mockGoogleDownload(after);
    const error = (await issuePublicMediaUrl(setup.asset as MediaAssetRow, {
      cloud: cloudPublishPreparer(),
    }).catch((e: unknown) => e)) as Error;
    expect(error.message).toBe(
      'O arquivo "banner-promocao.jpg" foi alterado no Google Drive depois de entrar na biblioteca, e o cliente aprovou a versão anterior. Escolha o arquivo de novo em "Escolher do Google Drive" (a versão nova entra como outra mídia), troque a mídia no post e peça a aprovação outra vez.',
    );
    expect(await getStorage().stat(cloudPublishTempRelative(setup.asset.ulid))).toBeNull();

    // A saída: a gestora escolhe o mesmo arquivo de novo no seletor; o job vê a alteração,
    // baixa, confere o conteúdo e cria a versão nova (a anterior continua no post, recusada).
    const ctx = await contextFor(setup.gestor);
    const { statuses } = await requestCloudImport(ctx, {
      connectionUlid: setup.connection.ulid,
      folderUlid: null,
      fileIds: [GOOGLE_FILE_ID],
    });
    const queued = (await getQueue(QueueName.Default).getJobs(['waiting', 'prioritized'])).find(
      (job) => job.name === JobName.ImportCloudFile && job.data.importId === statuses[0]?.id,
    );
    http
      .on('GET', `${GOOGLE_API}/drive/v3/files/${GOOGLE_FILE_ID}`, {
        query: { fields: 'id,name,mimeType,size,modifiedTime,thumbnailLink' },
      })
      .replyFixture('google/file.json');
    mockGoogleDownload(after);
    expect(await runCloudImport(queued?.data as CloudImportJob)).toBe('imported');
    const [fresh] = await getDb()
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.externalFileId, GOOGLE_FILE_ID))
      .orderBy(desc(mediaAssets.id))
      .limit(1);
    expect(fresh?.id).not.toBe(setup.asset.id);
    expect(fresh?.checksum).toBe(sha256(after));

    // A versão nova publica (o SHA-256 confere); a anterior continua recusada.
    mockGoogleDownload(after);
    const issued = await issuePublicMediaUrl(fresh as MediaAssetRow, {
      cloud: cloudPublishPreparer(),
    });
    expect(issued.mime).toBe('image/jpeg');
    expect(
      readFileSync(getStorage().absolutePath(cloudPublishTempRelative(fresh?.ulid ?? ''))),
    ).toEqual(after);
    mockGoogleDownload(after);
    await expect(
      issuePublicMediaUrl(setup.asset as MediaAssetRow, { cloud: cloudPublishPreparer() }),
    ).rejects.toThrow(/foi alterado no Google Drive depois de entrar na biblioteca/);
    http.assertDone();
  });

  it('conexão desfeita depois do download: o temporário não é reaproveitado (MIDIA-353)', async () => {
    const content = await jpeg(220, 220);
    const setup = await cloudPost({ content });
    const asset = setup.asset as MediaAssetRow;
    mockGoogleDownload(content);
    await issuePublicMediaUrl(asset, { cloud: cloudPublishPreparer() });
    expect(await getStorage().stat(cloudPublishTempRelative(asset.ulid))).not.toBeNull();
    await getDb()
      .update(cloudConnections)
      .set({ status: ConnectionStatus.Revoked, accessToken: null, refreshToken: null })
      .where(eq(cloudConnections.id, setup.connection.id));
    await expect(issuePublicMediaUrl(asset, { cloud: cloudPublishPreparer() })).rejects.toThrow(
      /^A mídia "banner-promocao\.jpg" está no Google Drive \(maria@padariacentral\.com\.br\), mas essa conexão precisa ser refeita/,
    );
    expect(googleDownloads()).toHaveLength(1);
  });
});
