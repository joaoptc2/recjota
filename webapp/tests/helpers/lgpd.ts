import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { createSession } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  approvalLinks,
  briefs,
  calendarEvents,
  clients,
  MorphType,
  mediaAssets,
  mediaFolders,
  notifications,
  postVersions,
  publishLogs,
  pushSubscriptions,
  reports,
  settings,
} from '@/server/db/schema';
import { MediaSource, RoleName, UserType } from '@/shared/enums';
import {
  attachMediaToPost,
  type ClientRow,
  createAccountMetricDaily,
  createApproval,
  createApprovalLink,
  createCampaign,
  createClient,
  createClientSettings,
  createCloudConnection,
  createComment,
  createHashtagSet,
  createInvitation,
  createMediaAsset,
  createPost,
  createPostMetric,
  createSocialAccount,
  createTask,
  createUser,
  type MediaAssetRow,
  type PostRow,
  type UserRow,
} from './factories';

/**
 * Um cliente com um pouco de tudo, para os testes da LGPD (exportação e exclusão; ARQUITETURA
 * §30): linhas em todas as tabelas com `client_id` (e nas filhas), arquivos no armazenamento
 * (original, miniatura, preview, logo, PDF, temporário da nuvem), pessoas (portal exclusivo,
 * portal com outro cliente, equipe da agência), sessões, inscrição de push, notificações e
 * auditoria. Devolve os segredos conhecidos (tokens em claro e hashes) para os testes procurarem
 * dentro do zip, e os caminhos dos arquivos.
 */

export interface SeededClient {
  client: ClientRow;
  other: ClientRow;
  post: PostRow;
  deletedPost: PostRow;
  asset: MediaAssetRow;
  deletedAsset: MediaAssetRow;
  cloudAsset: MediaAssetRow;
  exclusivePortalUser: UserRow;
  sharedPortalUser: UserRow;
  gestor: UserRow;
  creator: UserRow;
  owner: UserRow;
  /** Valores que nunca podem aparecer no zip. */
  secrets: string[];
  /** Arquivos do cliente no armazenamento (relativos a STORAGE_PATH). */
  files: {
    original: string;
    thumb: string;
    preview: string;
    deletedThumb: string;
    logo: string;
    pdf: string;
    cloudTemp: string;
    orphan: string;
  };
  /** Arquivos do outro cliente (nunca entram no zip nem saem na exclusão). */
  otherFiles: { thumb: string; pdf: string };
  otherAsset: MediaAssetRow;
  reportUlid: string;
  otherCaption: string;
}

async function put(root: string, relative: string, content: Buffer | string): Promise<void> {
  const absolute = path.join(root, relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

export async function seedClientWithEverything(
  storageRoot: string,
  options: { name?: string } = {},
): Promise<SeededClient> {
  const db = getDb();
  const owner = await createUser({ role: RoleName.Owner, name: 'Dona da Agência' });
  const client = await createClient({ name: options.name ?? 'Padaria Central' });
  const other = await createClient({ name: 'Outro Cliente Secreto' });
  await createClientSettings(client, { brandGuidelines: 'Tom acolhedor.' });

  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  const creator = await createUser({ role: RoleName.Criador, clients: [client] });
  const exclusivePortalUser = await createUser({
    role: RoleName.ClientAdmin,
    name: 'Aprovadora Exclusiva',
    email: `aprovadora-${client.id}@padaria.test`,
    clients: [client],
  });
  const sharedPortalUser = await createUser({
    role: RoleName.ClientViewer,
    name: 'Visualizador Compartilhado',
    clients: [client, other],
  });

  // Sessão, inscrição de push e notificação do usuário exclusivo do portal.
  const { session } = await createSession(exclusivePortalUser.id, {});
  const pushEndpoint = `https://push.exemplo.test/endpoint-secreto-${client.id}`;
  await db.insert(pushSubscriptions).values({
    userId: exclusivePortalUser.id,
    sessionId: session.id,
    endpoint: pushEndpoint,
    p256dh: 'BCHAVE-P256DH-SECRETA-DO-APARELHO',
    auth: 'AUTH-SECRETO-DO-APARELHO',
  });

  const account = await createSocialAccount({
    clientId: client.id,
    username: 'padaria_oficial',
    refreshToken: 'IGRTrefreshQueNaoPodeSair0000000000',
  });
  const accountToken = account.plainAccessToken ?? '';
  await createAccountMetricDaily(account, {
    date: '2026-11-30',
    raw: { paging: { next: `https://graph.instagram.com/x?access_token=${accountToken}` } },
  });
  const cloud = await createCloudConnection({
    clientId: client.id,
    userId: gestor.id,
    accessToken: 'ya29.tokenDaNuvemQueNaoPodeSair',
    refreshToken: '1//refreshDaNuvemQueNaoPodeSair',
    accountEmail: 'drive-da-padaria@exemplo.test',
  });

  const post = await createPost({
    clientId: client.id,
    socialAccountId: account.id,
    caption: 'Post exportado',
    state: 'published',
    publishMeta: { container: 'c-1', access_token: 'IGAAtokenNoPublishMetaSecreto' },
  });
  const deletedPost = await createPost({
    clientId: client.id,
    caption: 'Post na lixeira',
    deletedAt: new Date('2026-11-20T10:00:00Z'),
  });
  // Duas versões: o zip as traz da mais nova para a mais velha, como `Post::versions()`.
  await db.insert(postVersions).values([
    { postId: post.id, version: 1, snapshot: { caption: 'Post exportado' }, createdBy: gestor.id },
    {
      postId: post.id,
      version: 2,
      snapshot: { caption: 'Post exportado (v2)' },
      createdBy: gestor.id,
    },
  ]);

  // Mídia: com original e derivados; excluída (lixeira) com miniatura; da nuvem com temporário.
  const asset = await createMediaAsset({ clientId: client.id });
  const files = {
    original: `clients/${client.id}/midia/${asset.ulid}-foto.jpg`,
    thumb: `clients/${client.id}/derivados/${asset.ulid}-thumb.webp`,
    preview: `clients/${client.id}/derivados/${asset.ulid}-preview.webp`,
    deletedThumb: '',
    logo: `clients/${client.id}/logo-01J00000000000000000000000.webp`,
    pdf: `clients/${client.id}/relatorios/2026-11-abcdefghijkl.pdf`,
    cloudTemp: '',
    orphan: `clients/${client.id}/derivados/sobra-sem-registro.webp`,
  };
  await put(storageRoot, files.original, 'ORIGINAL-JPEG');
  await put(storageRoot, files.thumb, 'MINIATURA-WEBP');
  await put(storageRoot, files.preview, 'PREVIEW-WEBP');
  await put(storageRoot, files.orphan, 'SOBRA');
  await db
    .update(mediaAssets)
    .set({
      localPath: files.original,
      localThumbPath: files.thumb,
      localPreviewPath: files.preview,
    })
    .where(eq(mediaAssets.id, asset.id));
  const deletedAsset = await createMediaAsset({
    clientId: client.id,
    deletedAt: new Date('2026-11-21T10:00:00Z'),
  });
  files.deletedThumb = `clients/${client.id}/derivados/${deletedAsset.ulid}-thumb.webp`;
  await put(storageRoot, files.deletedThumb, 'MINIATURA-DA-LIXEIRA');
  await db
    .update(mediaAssets)
    .set({ localPath: null, localThumbPath: files.deletedThumb })
    .where(eq(mediaAssets.id, deletedAsset.id));
  const cloudAsset = await createMediaAsset({
    clientId: client.id,
    source: MediaSource.GoogleDrive,
    externalAccountId: cloud.id,
    externalFileId: 'drive-file-1',
    localPath: null,
  });
  files.cloudTemp = `tmp/nuvem-${cloudAsset.ulid}.bin`;
  await put(storageRoot, files.cloudTemp, 'DOWNLOAD-DA-NUVEM');
  await db
    .insert(mediaFolders)
    .values({ clientId: client.id, name: 'Campanha de Natal', path: 'Campanha de Natal' })
    .returning();
  await attachMediaToPost(post, asset);

  await put(storageRoot, files.logo, 'LOGO-WEBP');
  await db.update(clients).set({ logoPath: files.logo }).where(eq(clients.id, client.id));
  const [report] = await db
    .insert(reports)
    .values({
      clientId: client.id,
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      path: files.pdf,
      sizeBytes: 12,
      generatedAt: new Date('2026-12-01T09:00:00Z'),
    })
    .returning();
  await put(storageRoot, files.pdf, '%PDF-1.7 padaria');

  // Aprovação, link mágico (hash), comentários (interno e excluído), métricas e log de publicação.
  await createApproval({
    clientId: client.id,
    postId: post.id,
    postVersion: 1,
    post,
    requestedAt: new Date('2026-11-10T12:00:00Z'),
  });
  await createApproval({
    clientId: client.id,
    postId: post.id,
    postVersion: 2,
    post,
    requestedAt: new Date('2026-11-12T12:00:00Z'),
  });
  const { link, token: linkToken } = await createApprovalLink({
    clientId: client.id,
    postId: post.id,
    post,
    recipientEmail: exclusivePortalUser.email,
  });
  const { token: batchToken } = await createApprovalLink({
    clientId: client.id,
    post: null,
    scope: 'batch',
    recipientEmail: exclusivePortalUser.email,
  });
  // Datas fora da ordem do id: o zip segue `latest()` (a data), como `Post::comments()`.
  await createComment({
    post,
    body: 'Comentário do cliente',
    userId: exclusivePortalUser.id,
    createdAt: new Date('2026-11-21T10:00:00Z'),
  });
  await createComment({
    post,
    body: 'Nota interna da equipe',
    internal: true,
    userId: gestor.id,
    createdAt: new Date('2026-11-21T09:00:00Z'),
  });
  await createComment({
    post,
    body: 'Comentário apagado',
    createdAt: new Date('2026-11-21T11:00:00Z'),
    deletedAt: new Date('2026-11-22T10:00:00Z'),
  });
  await createPostMetric(post, { raw: { token: 'IGAAtokenNoRawDaMetricaSecreto' } });
  await db.insert(publishLogs).values({
    postId: post.id,
    stage: 'container',
    request: {
      image_url: 'https://agencia.example.com/m/x',
      access_token: 'IGAAtokenNoLogSecreto123',
    },
    response: { id: 'c-1' },
    succeeded: true,
  });
  await db.insert(publishLogs).values({
    postId: post.id,
    stage: 'publish',
    request: { creation_id: 'c-1' },
    response: { id: 'm-1' },
    succeeded: true,
  });

  await createCampaign({ clientId: client.id, name: 'Campanha de verão' });
  await createTask({ clientId: client.id, title: 'Tarefa da padaria' });

  // Registros excluídos (soft delete) que a exportação deixa de fora, como o Laravel
  // (CLIENTES-030, CLIENTES-290): conta com métrica diária, campanha, tarefa, briefing, evento e
  // uma pessoa da equipe desligada que continua vinculada.
  const removedAt = new Date('2026-11-25T10:00:00Z');
  const deletedAccount = await createSocialAccount({
    clientId: client.id,
    username: 'conta_excluida',
    deletedAt: removedAt,
  });
  await createAccountMetricDaily(deletedAccount, { date: '2026-11-29', followers: 777 });
  await createCampaign({ clientId: client.id, name: 'Campanha excluída', deletedAt: removedAt });
  await createTask({ clientId: client.id, title: 'Tarefa excluída', deletedAt: removedAt });
  await db
    .insert(briefs)
    .values({ clientId: client.id, title: 'Briefing excluído', body: 'x', deletedAt: removedAt });
  await db.insert(calendarEvents).values({
    clientId: client.id,
    title: 'Evento excluído',
    startsAt: new Date('2026-12-21T13:00:00Z'),
    deletedAt: removedAt,
  });
  await createUser({
    role: RoleName.Criador,
    name: 'Criadora Desligada',
    clients: [client],
    deletedAt: removedAt,
  });
  const [brief] = await db
    .insert(briefs)
    .values({ clientId: client.id, title: 'Briefing de dezembro', body: 'Ideias' })
    .returning();
  await createComment({
    clientId: client.id,
    commentableType: MorphType.Brief,
    commentableId: brief?.id ?? 0,
    body: 'Comentário no briefing',
  });
  await db.insert(calendarEvents).values({
    clientId: client.id,
    title: 'Inauguração',
    startsAt: new Date('2026-12-20T13:00:00Z'),
  });
  await createHashtagSet({ clientId: client.id, name: 'Natal', hashtags: ['#natal'] });
  const { token: inviteToken } = await createInvitation({
    clientId: client.id,
    type: UserType.Client,
    role: RoleName.ClientViewer,
    email: 'convidada-da-padaria@exemplo.test',
  });
  await db
    .insert(settings)
    .values({ key: 'cliente.preferencia', value: { tema: 'claro' }, clientId: client.id });

  // Notificações: do usuário exclusivo e de quem fica (a do gestor aponta para o post).
  await db.insert(notifications).values([
    {
      type: 'PostAwaitingApproval',
      notifiableType: MorphType.User,
      notifiableId: exclusivePortalUser.id,
      data: { post_ulid: post.ulid, cliente: client.name },
    },
    {
      type: 'ApprovalDecided',
      notifiableType: MorphType.User,
      notifiableId: gestor.id,
      data: { post_ulid: post.ulid, cliente: client.name },
    },
    {
      type: 'MonthlyReportReady',
      notifiableType: MorphType.User,
      notifiableId: sharedPortalUser.id,
      data: { report_ulid: report?.ulid, client_ulid: client.ulid, cliente: client.name },
    },
  ]);

  // Auditoria: do cliente, dos filhos (post, conta, nuvem) e do usuário exclusivo.
  await db.insert(activityLog).values([
    {
      logName: 'Client',
      description: 'updated',
      event: 'updated',
      subjectType: MorphType.Client,
      subjectId: client.id,
      causerType: MorphType.User,
      causerId: owner.id,
      properties: { attributes: { name: client.name }, old: { name: 'Nome antigo' } },
    },
    {
      logName: 'Post',
      description: 'updated',
      event: 'updated',
      subjectType: MorphType.Post,
      subjectId: post.id,
      properties: { attributes: { caption: 'Post exportado' } },
    },
    {
      logName: 'CloudConnection',
      description: 'Consentimento registrado',
      event: 'consent',
      subjectType: MorphType.CloudConnection,
      subjectId: cloud.id,
      properties: { account_email: 'drive-da-padaria@exemplo.test', token_mascarado: 'ya29…' },
    },
    {
      logName: 'SocialAccount',
      description: 'Consentimento registrado',
      event: 'consent',
      subjectType: MorphType.SocialAccount,
      subjectId: account.id,
      properties: { escopos: ['instagram_business_basic'] },
    },
    {
      logName: 'User',
      description: 'created',
      event: 'created',
      subjectType: MorphType.User,
      subjectId: exclusivePortalUser.id,
      properties: { attributes: { email: exclusivePortalUser.email } },
    },
  ]);

  // O outro cliente: nada dele pode entrar no zip nem sair na exclusão.
  const otherCaption = 'Legenda secreta do outro cliente';
  await createPost({ clientId: other.id, caption: otherCaption });
  const otherAsset = await createMediaAsset({ clientId: other.id });
  const otherFiles = {
    thumb: `clients/${other.id}/derivados/${otherAsset.ulid}-thumb.webp`,
    pdf: `clients/${other.id}/relatorios/2026-11-outro.pdf`,
  };
  await put(storageRoot, otherFiles.thumb, 'MINIATURA-DO-OUTRO');
  await put(storageRoot, otherFiles.pdf, '%PDF-outro');
  await db
    .update(mediaAssets)
    .set({ localThumbPath: otherFiles.thumb })
    .where(eq(mediaAssets.id, otherAsset.id));
  await db.insert(reports).values({
    clientId: other.id,
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    path: otherFiles.pdf,
    generatedAt: new Date('2026-12-01T09:00:00Z'),
  });

  const [linkRow] = await db
    .select({ token: approvalLinks.token })
    .from(approvalLinks)
    .where(eq(approvalLinks.id, link.id));
  const [freshClient] = await db.select().from(clients).where(eq(clients.id, client.id));
  return {
    client: freshClient ?? client,
    other,
    post,
    deletedPost,
    asset,
    deletedAsset,
    cloudAsset,
    exclusivePortalUser,
    sharedPortalUser,
    gestor,
    creator,
    owner,
    secrets: [
      accountToken,
      'IGRTrefreshQueNaoPodeSair0000000000',
      'ya29.tokenDaNuvemQueNaoPodeSair',
      '1//refreshDaNuvemQueNaoPodeSair',
      'IGAAtokenNoRawDaMetricaSecreto',
      'IGAAtokenNoLogSecreto123',
      'IGAAtokenNoPublishMetaSecreto',
      linkToken,
      batchToken,
      linkRow?.token ?? '',
      inviteToken,
      pushEndpoint,
      'BCHAVE-P256DH-SECRETA-DO-APARELHO',
      'AUTH-SECRETO-DO-APARELHO',
      // Caminhos internos do disco também não saem (CLIENTES-304).
      files.original,
      files.pdf,
    ].filter((secret) => secret !== ''),
    files,
    otherFiles,
    otherAsset,
    reportUlid: report?.ulid ?? '',
    otherCaption,
  };
}
