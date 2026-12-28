import { randomBytes, randomInt } from 'node:crypto';
import { hashPassword } from '@/server/auth/password';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  approvalLinks,
  approvals,
  campaigns,
  clientSettings,
  clients,
  clientUser,
  cloudConnections,
  comments,
  galleries,
  galleryItems,
  galleryReviewers,
  gallerySubmissions,
  hashtagSets,
  invitations,
  MorphType,
  mediaAssets,
  metricsAccountDaily,
  metricsPost,
  postMedia,
  posts,
  socialAccounts,
  tasks,
  users,
} from '@/server/db/schema';
import { encryptSecret, sha256Hex } from '@/server/lib/crypto';
import {
  AccountType,
  ApprovalLinkScope,
  type ApprovalRole,
  ApprovalStatus,
  ClientStatus,
  CloudProvider,
  ConnectionStatus,
  GalleryItemKind,
  GalleryMode,
  GalleryProofStatus,
  GalleryReviewerRole,
  GalleryStatus,
  GallerySubmissionChannel,
  MediaSource,
  PostStatus,
  PostType,
  RoleName,
  SocialPlatform,
  TaskPriority,
  TaskStatus,
  UserType,
} from '@/shared/enums';
import {
  defaultWatermark,
  filenameStem,
  type GallerySubmissionEntry,
  sortSubmissionEntries,
  submissionSnapshotSha256,
  type WatermarkConfig,
  watermarkHash,
} from '@/shared/rules/galleries';
import { APPROVAL_DEFAULTS } from '@/shared/rules/limits';

/**
 * Factories para os testes de integração — equivalentes às de
 * ../database/factories. Gravam direto no banco de teste do processo (ou no
 * `db`/transação passado em `options`) e devolvem a linha criada.
 *
 *   const client = await createClient({ settings: { approvalDeadlineHours: 24 } });
 *   const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
 *   const post = await createPost({ clientId: client.id, state: 'approved' });
 *   const { link, token } = await createApprovalLink({ post });
 *
 * Colunas internas (ulid, current_version, tokens) podem ser passadas aqui,
 * como nas factories do Laravel (que rodam sem guarda de mass assignment).
 * Tokens são passados em claro e gravados cifrados/hasheados como no código real.
 */

export type UserRow = typeof users.$inferSelect;
export type ClientRow = typeof clients.$inferSelect;
export type ClientSettingsRow = typeof clientSettings.$inferSelect;
export type ClientUserRow = typeof clientUser.$inferSelect;
export type SocialAccountRow = typeof socialAccounts.$inferSelect;
export type CampaignRow = typeof campaigns.$inferSelect;
export type PostRow = typeof posts.$inferSelect;
export type MediaAssetRow = typeof mediaAssets.$inferSelect;
export type PostMediaRow = typeof postMedia.$inferSelect;
export type ApprovalRow = typeof approvals.$inferSelect;
export type ApprovalLinkRow = typeof approvalLinks.$inferSelect;
export type CommentRow = typeof comments.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type InvitationRow = typeof invitations.$inferSelect;
export type HashtagSetRow = typeof hashtagSets.$inferSelect;
export type CloudConnectionRow = typeof cloudConnections.$inferSelect;
export type GalleryRow = typeof galleries.$inferSelect;
export type GalleryItemRow = typeof galleryItems.$inferSelect;
export type GalleryReviewerRow = typeof galleryReviewers.$inferSelect;
export type GallerySubmissionRow = typeof gallerySubmissions.$inferSelect;

export interface FactoryOptions {
  /** Banco ou transação onde gravar (padrão: o banco de teste do processo). */
  db?: DbOrTx;
}

/** Senha em claro de todo usuário criado por `createUser` (como no UserFactory). */
export const FACTORY_PASSWORD = 'password';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let sequence = 0;
/** Número crescente por processo, para valores únicos (e-mail, id externo...). */
export function nextSequence(): number {
  sequence += 1;
  return sequence;
}

export function minutesFromNow(minutes: number): Date {
  return new Date(Date.now() + minutes * MINUTE);
}

export function hoursFromNow(hours: number): Date {
  return new Date(Date.now() + hours * HOUR);
}

export function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * DAY);
}

const ALPHANUMERIC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Como `Str::random($n)`: letras e números. */
export function randomAlphanumeric(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ALPHANUMERIC[randomInt(ALPHANUMERIC.length)];
  }
  return out;
}

/** SHA-256 em hex (o que vai ao banco no lugar de tokens de link e convite). */
export function hashToken(plain: string): string {
  return sha256Hex(plain);
}

function database(options?: FactoryOptions): DbOrTx {
  return options?.db ?? getDb();
}

function first<T>(rows: T[], what: string): T {
  const [row] = rows;
  if (row === undefined) {
    throw new Error(`A factory não conseguiu gravar ${what}.`);
  }
  return row;
}

let passwordHash: Promise<string> | undefined;
/** Hash argon2id de FACTORY_PASSWORD, calculado uma vez por processo. */
export function factoryPasswordHash(): Promise<string> {
  passwordHash ??= hashPassword(FACTORY_PASSWORD);
  return passwordHash;
}

// ---------------------------------------------------------------------------
// Clientes

export type ClientSettingsAttrs = Partial<Omit<typeof clientSettings.$inferInsert, 'clientId'>>;

export type ClientAttrs = Partial<typeof clients.$inferInsert> & {
  /** Cria também `client_settings` (como `ClientFactory::configured()`). */
  settings?: true | ClientSettingsAttrs;
};

export type ClientWithSettings = ClientRow & { settings: ClientSettingsRow | null };

export async function createClient(
  attrs: ClientAttrs = {},
  options?: FactoryOptions,
): Promise<ClientWithSettings> {
  const { settings, ...columns } = attrs;
  const n = nextSequence();
  const name = columns.name ?? `Cliente ${n}`;
  const client = first(
    await database(options)
      .insert(clients)
      .values({
        name,
        legalName: `${name} LTDA`,
        document: `${String(10 + (n % 90)).padStart(2, '0')}.${String(n).padStart(3, '0')}.000/0001-${String(n % 100).padStart(2, '0')}`,
        brandColors: { primary: '#4F46E5' },
        timezone: 'America/Sao_Paulo',
        contractStart: new Date(Date.now() - 180 * DAY).toISOString().slice(0, 10),
        status: ClientStatus.Active,
        ...columns,
      })
      .returning(),
    'cliente',
  );
  const settingsRow =
    settings === undefined
      ? null
      : await createClientSettings(client, settings === true ? {} : settings, options);
  return { ...client, settings: settingsRow };
}

export async function createClientSettings(
  client: Pick<ClientRow, 'id'>,
  attrs: ClientSettingsAttrs = {},
  options?: FactoryOptions,
): Promise<ClientSettingsRow> {
  return first(
    await database(options)
      .insert(clientSettings)
      .values({
        clientId: client.id,
        approvalRequired: true,
        approvalDeadlineHours: APPROVAL_DEFAULTS.deadlineHours,
        minApprovals: APPROVAL_DEFAULTS.minApprovals,
        ...attrs,
      })
      .returning(),
    'configurações do cliente',
  );
}

// ---------------------------------------------------------------------------
// Usuários

export interface ClientLink {
  client: Pick<ClientRow, 'id'>;
  /** Papel do vínculo (padrão: o papel global do usuário). */
  role?: RoleName;
  isPrimaryContact?: boolean;
  /** Papel na aprovação (P1, `client_user.approval_role`); padrão `null` = derivado do papel. */
  approvalRole?: ApprovalRole | null;
  /** Recebe e-mails de aprovação (P1, `client_user.approval_emails`); padrão `null` = derivado. */
  approvalEmails?: boolean | null;
}

export type UserAttrs = Partial<typeof users.$inferInsert> & {
  /** Clientes a vincular em `client_user` (cliente ou `{ client, role, isPrimaryContact }`). */
  clients?: Array<Pick<ClientRow, 'id'> | ClientLink>;
};

/**
 * Usuário de agência ativo e verificado. Com `role`, o tipo acompanha o
 * papel (como `UserFactory::withRole()`); sem `role`, fica sem papel (nenhuma
 * permissão), como no Laravel. `modules` (P1) fica `null` (= teto do papel)
 * salvo quando passado: `createUser({ role, modules: [AppModule.Galerias] })`.
 */
export async function createUser(
  attrs: UserAttrs = {},
  options?: FactoryOptions,
): Promise<UserRow> {
  const { clients: links = [], ...columns } = attrs;
  const n = nextSequence();
  const role = columns.role ?? null;
  const user = first(
    await database(options)
      .insert(users)
      .values({
        name: `Pessoa ${n}`,
        email: `pessoa-${n}@exemplo.test`,
        emailVerifiedAt: new Date(),
        password: await factoryPasswordHash(),
        rememberToken: randomAlphanumeric(10),
        type: role === null ? UserType.Agency : RoleName.userType(role),
        timezone: 'America/Sao_Paulo',
        locale: 'pt_BR',
        isActive: true,
        ...columns,
        role,
      })
      .returning(),
    'usuário',
  );
  for (const link of links) {
    const normalized: ClientLink = 'client' in link ? link : { client: link };
    await attachUserToClient(user, normalized.client, normalized, options);
  }
  return user;
}

/** Vincula o usuário ao cliente (`client_user`). */
export async function attachUserToClient(
  user: Pick<UserRow, 'id' | 'role'>,
  client: Pick<ClientRow, 'id'>,
  link: Omit<ClientLink, 'client'> = {},
  options?: FactoryOptions,
): Promise<ClientUserRow> {
  const role = link.role ?? user.role;
  if (role === null) {
    throw new Error(
      'Vínculo com cliente sem papel: passe `role` para o usuário ou para o vínculo.',
    );
  }
  return first(
    await database(options)
      .insert(clientUser)
      .values({
        clientId: client.id,
        userId: user.id,
        role,
        isPrimaryContact: link.isPrimaryContact ?? false,
        approvalRole: link.approvalRole ?? null,
        approvalEmails: link.approvalEmails ?? null,
      })
      .returning(),
    'vínculo com cliente',
  );
}

// ---------------------------------------------------------------------------
// Contas sociais e nuvem

export type SocialAccountState = 'expiringSoon' | 'freshlyRefreshed' | 'expired' | 'creator';

export type SocialAccountAttrs = Partial<
  Omit<typeof socialAccounts.$inferInsert, 'accessToken' | 'refreshToken'>
> & {
  /** Token em claro (gravado cifrado). Padrão: um token falso. `null` = sem token. */
  accessToken?: string | null;
  refreshToken?: string | null;
  state?: SocialAccountState;
};

export type SocialAccountWithToken = SocialAccountRow & { plainAccessToken: string | null };

export async function createSocialAccount(
  attrs: SocialAccountAttrs = {},
  options?: FactoryOptions,
): Promise<SocialAccountWithToken> {
  const { state, accessToken, refreshToken, ...columns } = attrs;
  const n = nextSequence();
  const clientId = columns.clientId ?? (await createClient({}, options)).id;
  const plainAccessToken =
    accessToken === undefined ? `IGQ${randomBytes(32).toString('hex')}` : accessToken;
  const stateColumns: Partial<typeof socialAccounts.$inferInsert> =
    state === 'expiringSoon'
      ? { tokenExpiresAt: daysFromNow(4) }
      : state === 'freshlyRefreshed'
        ? { tokenRefreshedAt: hoursFromNow(-2) }
        : state === 'expired'
          ? { connectionStatus: ConnectionStatus.Expired, tokenExpiresAt: daysFromNow(-1) }
          : state === 'creator'
            ? { accountType: AccountType.Creator }
            : {};
  const row = first(
    await database(options)
      .insert(socialAccounts)
      .values({
        platform: SocialPlatform.Instagram,
        externalId: `178414${String(n).padStart(9, '0')}`,
        username: `conta_${n}`,
        displayName: `Conta ${n}`,
        accountType: AccountType.Business,
        tokenExpiresAt: daysFromNow(60),
        tokenRefreshedAt: daysFromNow(-2),
        // Conectada com todas as permissões pedidas (INSTAGRAM_SCOPES); a factory do Laravel
        // gravava só as duas obrigatórias, e sem a de métricas a coleta não chama os insights (§27).
        scopes: [
          'instagram_business_basic',
          'instagram_business_content_publish',
          'instagram_business_manage_comments',
          'instagram_business_manage_insights',
        ],
        connectionStatus: ConnectionStatus.Connected,
        ...stateColumns,
        ...columns,
        clientId,
        accessToken: plainAccessToken === null ? null : encryptSecret(plainAccessToken),
        refreshToken: refreshToken ? encryptSecret(refreshToken) : null,
      })
      .returning(),
    'conta social',
  );
  return { ...row, plainAccessToken };
}

export type CloudConnectionState = 'onedrive' | 'expiredToken' | 'expired';

export type CloudConnectionAttrs = Partial<
  Omit<typeof cloudConnections.$inferInsert, 'accessToken' | 'refreshToken'>
> & {
  accessToken?: string | null;
  refreshToken?: string | null;
  state?: CloudConnectionState;
};

export async function createCloudConnection(
  attrs: CloudConnectionAttrs = {},
  options?: FactoryOptions,
): Promise<CloudConnectionRow> {
  const { state, accessToken, refreshToken, ...columns } = attrs;
  const n = nextSequence();
  const onedrive = state === 'onedrive' || columns.provider === CloudProvider.OneDrive;
  const clientId =
    columns.clientId === undefined ? (await createClient({}, options)).id : columns.clientId;
  const userId = columns.userId ?? (await createUser({ role: RoleName.Gestor }, options)).id;
  const plainAccess =
    accessToken === undefined
      ? `${onedrive ? 'EwB.' : 'ya29.'}tokenDeAcessoFalso${randomBytes(20).toString('hex')}`
      : accessToken;
  const plainRefresh =
    refreshToken === undefined
      ? `${onedrive ? 'M.C5.' : '1//'}refreshTokenFalso${randomBytes(20).toString('hex')}`
      : refreshToken;
  return first(
    await database(options)
      .insert(cloudConnections)
      .values({
        provider: onedrive ? CloudProvider.OneDrive : CloudProvider.GoogleDrive,
        accountId: String(100_000_000_000 + n),
        accountEmail: `nuvem-${n}@exemplo.test`,
        accountName: `Conta de nuvem ${n}`,
        tokenExpiresAt: state === 'expiredToken' ? minutesFromNow(-10) : minutesFromNow(55),
        tokenRefreshedAt: new Date(),
        scopes: onedrive
          ? ['Files.Read', 'offline_access', 'Sites.Read.All']
          : ['https://www.googleapis.com/auth/drive.file'],
        status: state === 'expired' ? ConnectionStatus.Expired : ConnectionStatus.Connected,
        lastError:
          state === 'expired'
            ? 'O Google Drive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.'
            : null,
        consentGivenAt: new Date(),
        ...columns,
        clientId,
        userId,
        accessToken: plainAccess === null ? null : encryptSecret(plainAccess),
        refreshToken: plainRefresh === null ? null : encryptSecret(plainRefresh),
      })
      .returning(),
    'conexão de nuvem',
  );
}

// ---------------------------------------------------------------------------
// Campanhas, mídia e posts

export async function createCampaign(
  attrs: Partial<typeof campaigns.$inferInsert> = {},
  options?: FactoryOptions,
): Promise<CampaignRow> {
  const n = nextSequence();
  const now = new Date();
  const clientId = attrs.clientId ?? (await createClient({}, options)).id;
  return first(
    await database(options)
      .insert(campaigns)
      .values({
        name: `Campanha ${n}`,
        objective: 'Aumentar o alcance do perfil no mês.',
        startsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
        endsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - 1),
        color: '#6366F1',
        ...attrs,
        clientId,
      })
      .returning(),
    'campanha',
  );
}

export type MediaAssetKind = 'image' | 'square' | 'video';

export type MediaAssetAttrs = Partial<typeof mediaAssets.$inferInsert> & {
  kind?: MediaAssetKind;
  /** Duração do vídeo em segundos (padrão 30). */
  videoSeconds?: number;
};

/** Imagem 1080×1350 (4:5) por padrão; `kind: 'video'` cria um MP4 1080×1920. */
export async function createMediaAsset(
  attrs: MediaAssetAttrs = {},
  options?: FactoryOptions,
): Promise<MediaAssetRow> {
  const { kind = 'image', videoSeconds = 30, ...columns } = attrs;
  const n = nextSequence();
  const clientId = columns.clientId ?? (await createClient({}, options)).id;
  const kindColumns: Partial<typeof mediaAssets.$inferInsert> & { filename: string } =
    kind === 'video'
      ? {
          filename: `video-${n}.mp4`,
          mimeType: 'video/mp4',
          sizeBytes: 20_000_000,
          width: 1080,
          height: 1920,
          durationMs: videoSeconds * 1000,
        }
      : {
          filename: `imagem-${n}.jpg`,
          mimeType: 'image/jpeg',
          sizeBytes: 1_200_000,
          width: 1080,
          height: kind === 'square' ? 1080 : 1350,
        };
  return first(
    await database(options)
      .insert(mediaAssets)
      .values({
        source: MediaSource.Upload,
        checksum: randomBytes(32).toString('hex'),
        ...kindColumns,
        localPath: `clients/${clientId}/midia/${kindColumns.filename}`,
        ...columns,
        clientId,
      })
      .returning(),
    'mídia',
  );
}

export type PostState =
  | 'draft'
  | 'inReview'
  | 'awaitingClient'
  | 'approved'
  | 'scheduled'
  | 'published'
  | 'failed';

export type PostAttrs = Partial<typeof posts.$inferInsert> & { state?: PostState };

function postStateColumns(state: PostState): Partial<typeof posts.$inferInsert> {
  switch (state) {
    case 'draft':
      return { status: PostStatus.Draft, approvalStatus: ApprovalStatus.Pending };
    case 'inReview':
      return { status: PostStatus.InReview, approvalStatus: ApprovalStatus.Pending };
    case 'awaitingClient':
      return { status: PostStatus.AwaitingClient, approvalStatus: ApprovalStatus.Pending };
    case 'approved':
      return {
        status: PostStatus.Approved,
        approvalStatus: ApprovalStatus.Approved,
        approvedVersion: 1,
      };
    case 'scheduled':
      return {
        status: PostStatus.Scheduled,
        approvalStatus: ApprovalStatus.Approved,
        approvedVersion: 1,
      };
    case 'published':
      return {
        status: PostStatus.Published,
        approvalStatus: ApprovalStatus.Approved,
        approvedVersion: 1,
        publishedAt: daysFromNow(-randomInt(1, 21)),
      };
    case 'failed':
      return {
        status: PostStatus.Failed,
        lastError: 'Token da conta expirado. Reconecte a conta para retomar a publicação.',
        lastErrorIsPermanent: true,
        publishAttempts: 3,
      };
  }
}

/** Post de imagem em rascunho, agendado de 1 a 20 dias à frente (UTC), como o PostFactory. */
export async function createPost(
  attrs: PostAttrs = {},
  options?: FactoryOptions,
): Promise<PostRow> {
  const { state = 'draft', ...columns } = attrs;
  const n = nextSequence();
  const clientId = columns.clientId ?? (await createClient({}, options)).id;
  return first(
    await database(options)
      .insert(posts)
      .values({
        type: PostType.FeedImage,
        caption: `Legenda de teste número ${n}. #marketing #conteudo`,
        scheduledAt: daysFromNow(randomInt(1, 21)),
        status: PostStatus.Draft,
        approvalStatus: ApprovalStatus.Pending,
        currentVersion: 1,
        ...postStateColumns(state),
        ...columns,
        clientId,
      })
      .returning(),
    'post',
  );
}

/** Coloca a mídia no post (`post_media`), na próxima posição livre por padrão. */
export async function attachMediaToPost(
  post: Pick<PostRow, 'id'>,
  asset: Pick<MediaAssetRow, 'id'>,
  attrs: Partial<Omit<typeof postMedia.$inferInsert, 'postId' | 'mediaAssetId'>> = {},
  options?: FactoryOptions,
): Promise<PostMediaRow> {
  const db = database(options);
  let position = attrs.position;
  if (position === undefined) {
    const existing = await db.query.postMedia.findMany({
      where: (table, { eq }) => eq(table.postId, post.id),
      columns: { position: true },
    });
    position = existing.reduce((max, row) => Math.max(max, row.position + 1), 0);
  }
  return first(
    await db
      .insert(postMedia)
      .values({ ...attrs, position, postId: post.id, mediaAssetId: asset.id })
      .returning(),
    'mídia do post',
  );
}

/**
 * Conjunto de hashtags como a `HashtagSetFactory` (POSTS-086): "Conjunto
 * {n}" com `#marketing #conteudo #agencia`.
 */
export async function createHashtagSet(
  attrs: Partial<typeof hashtagSets.$inferInsert> = {},
  options?: FactoryOptions,
): Promise<HashtagSetRow> {
  const n = nextSequence();
  const clientId = attrs.clientId ?? (await createClient({}, options)).id;
  return first(
    await database(options)
      .insert(hashtagSets)
      .values({
        name: `Conjunto ${n}`,
        hashtags: ['#marketing', '#conteudo', '#agencia'],
        ...attrs,
        clientId,
      })
      .returning(),
    'conjunto de hashtags',
  );
}

/** Métrica de um post publicado (`metrics_post`), coletada agora por padrão. */
export async function createPostMetric(
  post: Pick<PostRow, 'id'>,
  attrs: Partial<Omit<typeof metricsPost.$inferInsert, 'postId'>> = {},
  options?: FactoryOptions,
): Promise<typeof metricsPost.$inferSelect> {
  return first(
    await database(options)
      .insert(metricsPost)
      .values({
        collectedAt: new Date(),
        reach: 1000,
        engagementRate: 5,
        ...attrs,
        postId: post.id,
      })
      .returning(),
    'métrica do post',
  );
}

/**
 * Linha diária da conta (`metrics_account_daily`), como a `MetricAccountDailyFactory`: o dia
 * (UTC, 'AAAA-MM-DD') é obrigatório; os números padrão podem ser trocados (ou nulos).
 */
export async function createAccountMetricDaily(
  account: Pick<SocialAccountRow, 'id'>,
  attrs: Partial<Omit<typeof metricsAccountDaily.$inferInsert, 'socialAccountId'>> & {
    date: string;
  },
  options?: FactoryOptions,
): Promise<typeof metricsAccountDaily.$inferSelect> {
  return first(
    await database(options)
      .insert(metricsAccountDaily)
      .values({
        followers: 1000,
        reach: 500,
        impressions: 800,
        profileViews: 20,
        websiteClicks: 3,
        ...attrs,
        socialAccountId: account.id,
      })
      .returning(),
    'métrica diária da conta',
  );
}

// ---------------------------------------------------------------------------
// Aprovação

type PostRef = Pick<PostRow, 'id' | 'clientId' | 'currentVersion'>;

export type ApprovalAttrs = Partial<typeof approvals.$inferInsert> & { post?: PostRef };

/** Pedido de aprovação pendente da versão atual do post, com prazo de 48 h. */
export async function createApproval(
  attrs: ApprovalAttrs = {},
  options?: FactoryOptions,
): Promise<ApprovalRow> {
  const { post: given, ...columns } = attrs;
  const post = given ?? (await createPost({ state: 'awaitingClient' }, options));
  return first(
    await database(options)
      .insert(approvals)
      .values({
        clientId: post.clientId,
        postId: post.id,
        postVersion: post.currentVersion,
        requestedAt: new Date(),
        dueAt: hoursFromNow(APPROVAL_DEFAULTS.deadlineHours),
        status: ApprovalStatus.Pending,
        ...columns,
      })
      .returning(),
    'aprovação',
  );
}

export type ApprovalLinkAttrs = Partial<Omit<typeof approvalLinks.$inferInsert, 'token'>> & {
  /** Post do link (padrão: um post aguardando cliente). `null` = link de lote/período. */
  post?: PostRef | null;
  /** Token em claro (padrão: 64 letras e números, como `ApprovalLink::generateToken()`). */
  token?: string;
};

/** Link mágico válido (7 dias, 20 usos) preso à versão atual do post. */
export async function createApprovalLink(
  attrs: ApprovalLinkAttrs = {},
  options?: FactoryOptions,
): Promise<{ link: ApprovalLinkRow; token: string }> {
  const { post: given, token = randomAlphanumeric(64), ...columns } = attrs;
  const post = given === undefined ? await createPost({ state: 'awaitingClient' }, options) : given;
  const clientId = columns.clientId ?? post?.clientId ?? (await createClient({}, options)).id;
  const link = first(
    await database(options)
      .insert(approvalLinks)
      .values({
        scope: post === null ? ApprovalLinkScope.Batch : ApprovalLinkScope.SinglePost,
        expiresAt: hoursFromNow(APPROVAL_DEFAULTS.magicLinkTtlHours),
        maxUses: 20,
        usedCount: 0,
        boundVersion: post?.currentVersion ?? null,
        ...columns,
        clientId,
        postId: post?.id ?? null,
        token: hashToken(token),
      })
      .returning(),
    'link de aprovação',
  );
  return { link, token };
}

// ---------------------------------------------------------------------------
// Comentários, tarefas e convites

export type CommentAttrs = Partial<typeof comments.$inferInsert> & {
  /** Comenta neste post (herda o cliente dele), como `CommentFactory::forPost()`. */
  post?: Pick<PostRow, 'id' | 'clientId'>;
  internal?: boolean;
};

export async function createComment(
  attrs: CommentAttrs = {},
  options?: FactoryOptions,
): Promise<CommentRow> {
  const { post: given, internal, ...columns } = attrs;
  const post =
    given ??
    (columns.commentableId === undefined
      ? await createPost(
          columns.clientId === undefined ? {} : { clientId: columns.clientId },
          options,
        )
      : undefined);
  const clientId = columns.clientId ?? post?.clientId;
  if (clientId === undefined) {
    throw new Error('Comentário sem cliente: passe `post` ou `clientId`.');
  }
  return first(
    await database(options)
      .insert(comments)
      .values({
        body: `Comentário de teste ${nextSequence()}.`,
        isInternal: internal ?? false,
        commentableType: MorphType.Post,
        commentableId: post?.id ?? 0,
        ...columns,
        clientId,
      })
      .returning(),
    'comentário',
  );
}

export async function createTask(
  attrs: Partial<typeof tasks.$inferInsert> = {},
  options?: FactoryOptions,
): Promise<TaskRow> {
  const n = nextSequence();
  const clientId = attrs.clientId ?? (await createClient({}, options)).id;
  return first(
    await database(options)
      .insert(tasks)
      .values({
        title: `Tarefa ${n}`,
        description: 'Descrição da tarefa de teste.',
        dueAt: daysFromNow(randomInt(-5, 16)),
        priority: TaskPriority.Normal,
        status: TaskStatus.Todo,
        ...attrs,
        clientId,
      })
      .returning(),
    'tarefa',
  );
}

export type InvitationState = 'expired' | 'accepted';

export type InvitationAttrs = Partial<Omit<typeof invitations.$inferInsert, 'token'>> & {
  token?: string;
  state?: InvitationState;
};

/** Convite de criador da agência válido por 7 dias (como o InvitationFactory). */
export async function createInvitation(
  attrs: InvitationAttrs = {},
  options?: FactoryOptions,
): Promise<{ invitation: InvitationRow; token: string }> {
  const { token = randomAlphanumeric(64), state, ...columns } = attrs;
  const n = nextSequence();
  const invitation = first(
    await database(options)
      .insert(invitations)
      .values({
        email: `convidado-${n}@exemplo.test`,
        name: `Convidado ${n}`,
        type: UserType.Agency,
        role: RoleName.Criador,
        clientId: null,
        expiresAt: state === 'expired' ? daysFromNow(-1) : daysFromNow(7),
        acceptedAt: state === 'accepted' ? hoursFromNow(-1) : null,
        ...columns,
        token: hashToken(token),
      })
      .returning(),
    'convite',
  );
  return { invitation, token };
}

// ---------------------------------------------------------------------------
// Galerias (só do webapp; ESPEC-FASES-2-4, F.3)

export type GalleryAttrs = Partial<typeof galleries.$inferInsert> & {
  /** Situação inicial pronta: `published` = aberta para escolha (com `published_at`). */
  state?: 'draft' | 'published' | 'submitted' | 'delivered' | 'closed';
};

function galleryStateColumns(state: NonNullable<GalleryAttrs['state']>) {
  const now = new Date();
  switch (state) {
    case 'draft':
      return { status: GalleryStatus.Draft };
    case 'published':
      return { status: GalleryStatus.Open, publishedAt: now };
    case 'submitted':
      return { status: GalleryStatus.Submitted, publishedAt: now, submittedAt: now };
    case 'delivered':
      return {
        status: GalleryStatus.Delivered,
        publishedAt: now,
        deliveredAt: now,
        releaseVersion: 1,
      };
    case 'closed':
      return {
        status: GalleryStatus.Closed,
        statusBeforeClose: GalleryStatus.Open,
        publishedAt: now,
        closedAt: now,
        closedReason: 'agency' as const,
      };
  }
}

/**
 * Galeria em rascunho no modo "Seleção e entrega" (pacote de 25 fotos, extra a R$ 40,00, escolha
 * em 7 dias e disponível por 90), com a marca padrão e o hash dela.
 */
export async function createGallery(
  attrs: GalleryAttrs = {},
  options?: FactoryOptions,
): Promise<GalleryRow> {
  const { state = 'draft', ...columns } = attrs;
  const n = nextSequence();
  const clientId = columns.clientId ?? (await createClient({}, options)).id;
  const watermark: WatermarkConfig = columns.watermark ?? defaultWatermark('RecJota');
  return first(
    await database(options)
      .insert(galleries)
      .values({
        title: `Sessão ${n}`,
        mode: GalleryMode.Selection,
        includedCount: 25,
        allowExtras: true,
        extraPriceCents: 4000,
        selectionDueAt: daysFromNow(7),
        expiresAt: daysFromNow(90),
        ...galleryStateColumns(state),
        ...columns,
        clientId,
        watermark,
        watermarkHash: columns.watermarkHash ?? watermarkHash(watermark),
      })
      .returning(),
    'galeria',
  );
}

export type GalleryItemAttrs = Partial<typeof galleryItems.$inferInsert> & {
  /** Galeria do item (herda o cliente; padrão: uma galeria nova). */
  gallery?: Pick<GalleryRow, 'id' | 'clientId'>;
  /** Mídia da biblioteca (padrão: uma imagem nova do mesmo cliente). */
  mediaAsset?: Pick<MediaAssetRow, 'id' | 'filename'>;
};

/** Foto da galeria sobre uma mídia da biblioteca do mesmo cliente, com a prova pronta. */
export async function createGalleryItem(
  attrs: GalleryItemAttrs = {},
  options?: FactoryOptions,
): Promise<GalleryItemRow> {
  // A posição é reservada antes de qualquer await: itens criados em paralelo
  // (Promise.all) ficam na ordem da chamada, não na ordem em que terminam.
  const position = nextSequence();
  const { gallery: given, mediaAsset: givenAsset, ...columns } = attrs;
  const gallery = given ?? (await createGallery({}, options));
  const asset = givenAsset ?? (await createMediaAsset({ clientId: gallery.clientId }, options));
  const filename = columns.originalFilename ?? asset.filename;
  return first(
    await database(options)
      .insert(galleryItems)
      .values({
        kind: GalleryItemKind.Photo,
        position,
        proofStatus: GalleryProofStatus.Ready,
        ...columns,
        clientId: gallery.clientId,
        galleryId: gallery.id,
        mediaAssetId: asset.id,
        originalFilename: filename,
        filenameStem: columns.filenameStem ?? filenameStem(filename),
      })
      .returning(),
    'item da galeria',
  );
}

export type GalleryReviewerAttrs = Partial<typeof galleryReviewers.$inferInsert> & {
  gallery?: Pick<GalleryRow, 'id' | 'clientId'>;
  /** Token em claro do link (padrão: 64 letras e números); `null` = pessoa do portal, sem link. */
  token?: string | null;
};

/**
 * Pessoa que decide, com link pessoal: grava o SHA-256 do token e a cópia cifrada, como o caso de
 * uso, e devolve o token em claro (para abrir `/galeria/<token>` nos testes).
 */
export async function createGalleryReviewer(
  attrs: GalleryReviewerAttrs = {},
  options?: FactoryOptions,
): Promise<{ reviewer: GalleryReviewerRow; token: string | null }> {
  const { gallery: given, token: givenToken, ...columns } = attrs;
  const gallery = given ?? (await createGallery({ state: 'published' }, options));
  const n = nextSequence();
  const token =
    givenToken === null || columns.userId !== undefined
      ? null
      : (givenToken ?? randomAlphanumeric(64));
  const reviewer = first(
    await database(options)
      .insert(galleryReviewers)
      .values({
        name: `Pessoa da galeria ${n}`,
        email: `galeria-${n}@exemplo.test`,
        role: GalleryReviewerRole.Decider,
        ...columns,
        clientId: gallery.clientId,
        galleryId: gallery.id,
        tokenHash: token === null ? null : hashToken(token),
        tokenEncrypted: token === null ? null : encryptSecret(token),
        tokenIssuedAt: token === null ? null : new Date(),
      })
      .returning(),
    'pessoa da galeria',
  );
  return { reviewer, token };
}

export type GallerySubmissionAttrs = Partial<
  Omit<typeof gallerySubmissions.$inferInsert, 'items'>
> & {
  gallery: Pick<
    GalleryRow,
    'id' | 'clientId' | 'ulid' | 'round' | 'includedCount' | 'extraPriceCents'
  >;
  /** Itens enviados (padrão: nenhum). */
  items?: ReadonlyArray<Pick<GalleryItemRow, 'ulid' | 'originalFilename' | 'position'>>;
};

/** Comprovante da escolha pelo link, com o retrato ordenado e o SHA-256 calculados como no caso de uso. */
export async function createGallerySubmission(
  attrs: GallerySubmissionAttrs,
  options?: FactoryOptions,
): Promise<GallerySubmissionRow> {
  const { gallery, items: chosen = [], ...columns } = attrs;
  const entries: GallerySubmissionEntry[] = sortSubmissionEntries(
    chosen.map((item) => ({ u: item.ulid, f: item.originalFilename, p: item.position })),
  );
  const included = gallery.includedCount;
  const extraCount = included === null ? 0 : Math.max(0, entries.length - included);
  const submittedAt = columns.submittedAt ?? new Date();
  const name = columns.submittedByName ?? 'Dra. Ana';
  const email = columns.submittedByEmail ?? 'ana@clinica.test';
  const round = columns.round ?? gallery.round;
  return first(
    await database(options)
      .insert(gallerySubmissions)
      .values({
        channel: GallerySubmissionChannel.Link,
        itemCount: entries.length,
        extraCount,
        includedCountSnapshot: included,
        extraUnitPriceCents: gallery.extraPriceCents,
        extraTotalCents: extraCount * (gallery.extraPriceCents ?? 0),
        ip: '203.0.113.7',
        userAgent: 'Mozilla/5.0 (teste)',
        snapshotSha256: submissionSnapshotSha256({
          galleryUlid: gallery.ulid,
          round,
          items: entries,
          includedCount: included,
          extraCount,
          extraUnitPriceCents: gallery.extraPriceCents,
          submittedAt,
          submittedBy: { name, email },
        }),
        ...columns,
        clientId: gallery.clientId,
        galleryId: gallery.id,
        round,
        items: entries,
        submittedAt,
        submittedByName: name,
        submittedByEmail: email,
      })
      .returning(),
    'comprovante da escolha',
  );
}
