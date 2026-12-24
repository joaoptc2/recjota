import 'server-only';
import { createHash } from 'node:crypto';
import { and, count, eq, isNull, sql } from 'drizzle-orm';
import { AccountType } from '../../shared/enums/account-type';
import { ApprovalStatus } from '../../shared/enums/approval-status';
import { ClientStatus } from '../../shared/enums/client-status';
import { ConnectionStatus } from '../../shared/enums/connection-status';
import { PostStatus } from '../../shared/enums/post-status';
import { PostType } from '../../shared/enums/post-type';
import { RoleName } from '../../shared/enums/role-name';
import { SocialPlatform } from '../../shared/enums/social-platform';
import { TaskPriority } from '../../shared/enums/task-priority';
import { TaskStatus } from '../../shared/enums/task-status';
import { APPROVAL_DEFAULTS } from '../../shared/rules/limits';
import { hashPassword } from '../auth/password';
import { encryptSecret, randomToken } from '../lib/crypto';
import { formatInTimeZone } from '../lib/dates';
import { getEnv } from '../lib/env';
import { type Database, getDb, type Transaction } from './client';
import {
  campaigns,
  clientSettings,
  clients,
  clientUser,
  comments,
  MorphType,
  posts,
  socialAccounts,
  tasks,
  users,
} from './schema';

/**
 * Dados de demonstração — equivalente a ../database/seeders/DemoSeeder.php:
 * agência com 2 clientes (Acme Café e Bonsai Studio, com configurações) e 5
 * usuários de papéis diferentes, para conferir o sistema à mão e para o teste
 * de isolamento ter dados reais. Cada cliente sem posts ganha uma conta do
 * Instagram fictícia, uma campanha, 4 posts em estados diferentes, 2
 * comentários e 2 tarefas.
 *
 * Idempotente: rodar de novo não duplica nada. Usuário e cliente que já
 * existem são mantidos (como o firstOrCreate do Laravel); papel, e-mail
 * verificado, configurações e vínculos são reaplicados.
 *
 * Senha de todos os usuários: senha-demo-2026.
 */

export const DEMO_PASSWORD = 'senha-demo-2026';

export interface DemoUserSpec {
  name: string;
  email: string;
  role: RoleName;
}

export const DEMO_USERS = {
  owner: { name: 'Ana Owner', email: 'owner@agencia.test', role: RoleName.Owner },
  gestor: { name: 'Gabriel Gestor', email: 'gestor@agencia.test', role: RoleName.Gestor },
  criador: { name: 'Carla Criadora', email: 'criador@agencia.test', role: RoleName.Criador },
  acmeAdmin: { name: 'Marcos da Acme', email: 'aprovador@acme.test', role: RoleName.ClientAdmin },
  bonsaiViewer: {
    name: 'Júlia do Bonsai',
    email: 'leitor@bonsai.test',
    role: RoleName.ClientViewer,
  },
} as const satisfies Record<string, DemoUserSpec>;

export const DEMO_CLIENTS = {
  acme: {
    name: 'Acme Café',
    primaryColor: '#B45309',
    settings: { approvalRequired: true, approvalDeadlineHours: 24 },
  },
  bonsai: {
    name: 'Bonsai Studio',
    primaryColor: '#0F766E',
    settings: { approvalRequired: true, autoPublishOnApproval: true },
  },
} as const;

export interface SeedSummary {
  usersCreated: number;
  clientsCreated: number;
  /** Clientes que ganharam o conteúdo de exemplo nesta execução. */
  contentCreatedFor: string[];
}

type Tx = Transaction;
type UserRow = typeof users.$inferSelect;
type ClientRow = typeof clients.$inferSelect;
type ClientSettingsInput = Partial<
  Pick<
    typeof clientSettings.$inferInsert,
    | 'approvalRequired'
    | 'internalReviewRequired'
    | 'approvalDeadlineHours'
    | 'autoPublishOnApproval'
    | 'minApprovals'
  >
>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Roda o seed numa transação (tudo ou nada). */
export async function seedDemo(database: Database = getDb()): Promise<SeedSummary> {
  return database.transaction((tx) => new DemoSeeder(tx).run());
}

class DemoSeeder {
  private readonly summary: SeedSummary = {
    usersCreated: 0,
    clientsCreated: 0,
    contentCreatedFor: [],
  };
  private passwordHash: Promise<string> | undefined;
  private readonly now = new Date();

  constructor(private readonly tx: Tx) {}

  async run(): Promise<SeedSummary> {
    const owner = await this.user(DEMO_USERS.owner);
    const gestor = await this.user(DEMO_USERS.gestor);
    const criador = await this.user(DEMO_USERS.criador);

    const acme = await this.client(DEMO_CLIENTS.acme, owner);
    const bonsai = await this.client(DEMO_CLIENTS.bonsai, owner);

    // Gestor e criadora atendem os dois clientes; owner enxerga tudo por papel.
    for (const client of [acme, bonsai]) {
      await this.attach(gestor, client, RoleName.Gestor);
      await this.attach(criador, client, RoleName.Criador);
    }

    // Um aprovador em cada cliente — é isto que o teste de isolamento usa.
    const acmeAdmin = await this.user(DEMO_USERS.acmeAdmin);
    await this.attach(acmeAdmin, acme, RoleName.ClientAdmin, true);

    const bonsaiViewer = await this.user(DEMO_USERS.bonsaiViewer);
    await this.attach(bonsaiViewer, bonsai, RoleName.ClientViewer, true);

    for (const client of [acme, bonsai]) {
      await this.content(client, gestor, criador);
    }

    return this.summary;
  }

  private hashPassword(): Promise<string> {
    // argon2id (src/server/auth/password.ts); calculado uma vez por execução.
    this.passwordHash ??= hashPassword(DEMO_PASSWORD);
    return this.passwordHash;
  }

  private async user(spec: DemoUserSpec): Promise<UserRow> {
    const email = spec.email.toLowerCase();
    const [existing] = await this.tx
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`)
      .limit(1);

    let row = existing;
    if (row === undefined) {
      const [created] = await this.tx
        .insert(users)
        .values({
          name: spec.name,
          email,
          password: await this.hashPassword(),
          type: RoleName.userType(spec.role),
          role: spec.role,
          timezone: getEnv().AGENCY_DEFAULT_TIMEZONE,
          locale: 'pt_BR',
          isActive: true,
          emailVerifiedAt: this.now,
        })
        .returning();
      row = required(created, 'usuário');
      this.summary.usersCreated++;
    }

    // forceFill(email_verified_at) + syncRoles([papel]) do Laravel.
    const [updated] = await this.tx
      .update(users)
      .set({ emailVerifiedAt: this.now, role: spec.role })
      .where(eq(users.id, row.id))
      .returning();
    return required(updated, 'usuário');
  }

  private async client(
    spec: (typeof DEMO_CLIENTS)[keyof typeof DEMO_CLIENTS],
    creator: UserRow,
  ): Promise<ClientRow> {
    const [existing] = await this.tx
      .select()
      .from(clients)
      .where(and(eq(clients.name, spec.name), isNull(clients.deletedAt)))
      .limit(1);

    let row = existing;
    if (row === undefined) {
      const [created] = await this.tx
        .insert(clients)
        .values({
          name: spec.name,
          legalName: `${spec.name} LTDA`,
          brandColors: { primary: spec.primaryColor },
          timezone: getEnv().AGENCY_DEFAULT_TIMEZONE,
          contractStart: isoDate(addMonths(this.now, -6)),
          status: ClientStatus.Active,
          createdBy: creator.id,
        })
        .returning();
      row = required(created, 'cliente');
      this.summary.clientsCreated++;
    }

    // ClientSetting::updateOrCreate(['client_id' => ...], padrões + específicos).
    const values: Required<ClientSettingsInput> = {
      approvalRequired: true,
      internalReviewRequired: false,
      approvalDeadlineHours: APPROVAL_DEFAULTS.deadlineHours,
      autoPublishOnApproval: false,
      minApprovals: APPROVAL_DEFAULTS.minApprovals,
      ...(spec.settings as ClientSettingsInput),
    };
    await this.tx
      .insert(clientSettings)
      .values({ clientId: row.id, ...values })
      .onConflictDoUpdate({
        target: clientSettings.clientId,
        set: { ...values, updatedAt: this.now },
      });

    return row;
  }

  /** `syncWithoutDetaching` com os dados do vínculo. */
  private async attach(
    user: UserRow,
    client: ClientRow,
    role: RoleName,
    primary = false,
  ): Promise<void> {
    await this.tx
      .insert(clientUser)
      .values({ clientId: client.id, userId: user.id, role, isPrimaryContact: primary })
      .onConflictDoUpdate({
        target: [clientUser.clientId, clientUser.userId],
        set: { role, isPrimaryContact: primary, updatedAt: this.now },
      });
  }

  private async content(client: ClientRow, gestor: UserRow, criador: UserRow): Promise<void> {
    const [existingPosts] = await this.tx
      .select({ total: count() })
      .from(posts)
      .where(and(eq(posts.clientId, client.id), isNull(posts.deletedAt)));
    if ((existingPosts?.total ?? 0) > 0) {
      return;
    }

    const slug = compactSlug(client.name);
    const account = await this.socialAccount(client, slug);

    const [campaign] = await this.tx
      .insert(campaigns)
      .values({
        clientId: client.id,
        name: `Lançamento ${formatInTimeZone(this.now, 'LLLL', 'UTC')}`,
        objective: 'Apresentar a nova linha e gerar visitas à loja.',
        startsAt: startOfMonthUtc(this.now),
        endsAt: endOfMonthUtc(this.now),
        createdBy: gestor.id,
      })
      .returning();

    const base = {
      clientId: client.id,
      socialAccountId: account.id,
      campaignId: required(campaign, 'campanha').id,
      createdBy: criador.id,
      currentVersion: 1,
    };
    const day = (offsetDays: number, hour: number, minute = 0) => {
      const date = new Date(this.now.getTime() + offsetDays * DAY);
      date.setUTCHours(hour, minute, 0, 0);
      return date;
    };
    const publishedAt = new Date(this.now.getTime() - 3 * DAY);

    await this.tx.insert(posts).values([
      {
        ...base,
        type: PostType.Carousel,
        caption: `Chegou a nova linha. Deslize para ver tudo. #novidade #${slug}`,
        scheduledAt: day(2, 21),
        status: PostStatus.AwaitingClient,
        approvalStatus: ApprovalStatus.Pending,
      },
      {
        ...base,
        type: PostType.Reel,
        caption: 'Bastidores de quem faz acontecer. #bastidores',
        scheduledAt: day(5, 22, 30),
        status: PostStatus.Approved,
        approvalStatus: ApprovalStatus.Approved,
        approvedVersion: 1,
      },
      {
        ...base,
        type: PostType.FeedImage,
        caption: 'Obrigado por mais um mês incrível com vocês. #gratidao',
        scheduledAt: publishedAt,
        publishedAt,
        status: PostStatus.Published,
        approvalStatus: ApprovalStatus.Approved,
        approvedVersion: 1,
      },
    ]);

    const [failed] = await this.tx
      .insert(posts)
      .values({
        ...base,
        type: PostType.FeedImage,
        caption: 'Post que não subiu — serve para conferir o painel de erros.',
        scheduledAt: new Date(this.now.getTime() - DAY),
        status: PostStatus.Failed,
        approvalStatus: ApprovalStatus.Pending,
        lastError: 'Token da conta expirado. Reconecte a conta para retomar a publicação.',
        lastErrorIsPermanent: true,
        publishAttempts: 3,
      })
      .returning();
    const failedPost = required(failed, 'post');

    await this.tx.insert(comments).values([
      {
        clientId: client.id,
        commentableType: MorphType.Post,
        commentableId: failedPost.id,
        userId: gestor.id,
        body: 'Comentário interno: reconectar a conta antes de tentar de novo.',
        isInternal: true,
      },
      {
        clientId: client.id,
        commentableType: MorphType.Post,
        commentableId: failedPost.id,
        userId: gestor.id,
        body: 'Estamos reagendando esta publicação, sem impacto no calendário.',
        isInternal: false,
      },
    ]);

    await this.tx.insert(tasks).values([
      {
        clientId: client.id,
        title: 'Fechar pauta da próxima quinzena',
        assigneeId: criador.id,
        createdBy: gestor.id,
        dueAt: new Date(this.now.getTime() + 3 * DAY),
        priority: TaskPriority.Normal,
        status: TaskStatus.Doing,
      },
      {
        clientId: client.id,
        title: 'Coletar depoimentos em vídeo',
        assigneeId: gestor.id,
        createdBy: gestor.id,
        dueAt: new Date(this.now.getTime() - 2 * DAY),
        priority: TaskPriority.Normal,
        status: TaskStatus.Todo,
      },
    ]);

    this.summary.contentCreatedFor.push(client.name);
  }

  /** Conta do Instagram fictícia (token falso, cifrado como os reais). */
  private async socialAccount(client: ClientRow, slug: string) {
    const externalId = `178414${digitsFrom(client.ulid, 9)}`;
    const [existing] = await this.tx
      .select()
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.platform, SocialPlatform.Instagram),
          eq(socialAccounts.externalId, externalId),
        ),
      )
      .limit(1);
    if (existing) {
      return existing;
    }
    const [created] = await this.tx
      .insert(socialAccounts)
      .values({
        clientId: client.id,
        platform: SocialPlatform.Instagram,
        externalId,
        username: slug,
        displayName: client.name,
        accountType: AccountType.Business,
        accessToken: encryptSecret(`IGQdemo${randomToken(24)}`),
        tokenExpiresAt: new Date(this.now.getTime() + 60 * DAY),
        tokenRefreshedAt: new Date(this.now.getTime() - 2 * DAY),
        scopes: [
          'instagram_business_basic',
          'instagram_business_content_publish',
          'instagram_business_manage_comments',
          'instagram_business_manage_insights',
        ],
        connectionStatus: ConnectionStatus.Connected,
      })
      .returning();
    return required(created, 'conta social');
  }
}

function required<T>(row: T | undefined, what: string): T {
  if (row === undefined) {
    throw new Error(`O seed não conseguiu gravar ${what}. Confira o banco e rode de novo.`);
  }
  return row;
}

/** `Str::slug($nome, '')`: sem acento, minúsculo, só letras e números. */
export function compactSlug(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** `n` dígitos estáveis derivados de `seed` (id externo fictício e único). */
function digitsFrom(seed: string, n: number): string {
  const value = BigInt(`0x${createHash('sha256').update(seed).digest('hex').slice(0, 15)}`);
  return (value % 10n ** BigInt(n)).toString().padStart(n, '0');
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addMonths(date: Date, months: number): Date {
  const copy = new Date(date.getTime());
  copy.setUTCMonth(copy.getUTCMonth() + months);
  return copy;
}

function startOfMonthUtc(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function endOfMonthUtc(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) - 1);
}
