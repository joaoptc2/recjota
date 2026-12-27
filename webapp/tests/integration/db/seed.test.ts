import { verify } from '@node-rs/argon2';
import { asc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { getDb, getPool } from '@/server/db/client';
import { clientSettings, clients, clientUser, socialAccounts, users } from '@/server/db/schema';
import { DEMO_PASSWORD, DEMO_USERS, seedDemo } from '@/server/db/seed';
import { decryptSecret } from '@/server/lib/crypto';
import { RoleName, UserType } from '@/shared/enums';
import { resetDb } from '../../helpers/db';

const COUNTED_TABLES = [
  'users',
  'clients',
  'client_settings',
  'client_user',
  'social_accounts',
  'campaigns',
  'posts',
  'comments',
  'tasks',
] as const;

async function counts(): Promise<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const table of COUNTED_TABLES) {
    const { rows } = await getPool().query<{ total: number }>(
      `select count(*)::int as total from ${table}`,
    );
    result[table] = rows[0]?.total ?? -1;
  }
  return result;
}

describe('seed de demonstração (npm run db:seed)', () => {
  beforeAll(async () => {
    await resetDb();
  });

  it('cria a agência demo e roda de novo sem duplicar nada', async () => {
    const first = await seedDemo();
    expect(first).toEqual({
      usersCreated: 5,
      clientsCreated: 2,
      contentCreatedFor: ['Acme Café', 'Bonsai Studio'],
    });
    const afterFirst = await counts();
    expect(afterFirst).toEqual({
      users: 5,
      clients: 2,
      client_settings: 2,
      client_user: 6,
      social_accounts: 2,
      campaigns: 2,
      posts: 8,
      comments: 4,
      tasks: 4,
    });

    const second = await seedDemo();
    expect(second).toEqual({ usersCreated: 0, clientsCreated: 0, contentCreatedFor: [] });
    expect(await counts()).toEqual(afterFirst);
  });

  it('os 5 usuários têm os e-mails, papéis e tipos do Laravel e a senha em argon2id', async () => {
    const rows = await getDb().select().from(users).orderBy(asc(users.id));
    expect(rows.map((u) => [u.email, u.role, u.type])).toEqual([
      ['owner@agencia.test', RoleName.Owner, UserType.Agency],
      ['gestor@agencia.test', RoleName.Gestor, UserType.Agency],
      ['criador@agencia.test', RoleName.Criador, UserType.Agency],
      ['aprovador@acme.test', RoleName.ClientAdmin, UserType.Client],
      ['leitor@bonsai.test', RoleName.ClientViewer, UserType.Client],
    ]);
    for (const user of rows) {
      expect(user.password.startsWith('$argon2id$')).toBe(true);
      expect(user.emailVerifiedAt).toBeInstanceOf(Date);
      expect(user.isActive).toBe(true);
      expect(user.ulid).toHaveLength(26);
    }
    const owner = rows[0];
    expect(owner && (await verify(owner.password, DEMO_PASSWORD))).toBe(true);
    expect(owner && (await verify(owner.password, 'outra-senha'))).toBe(false);
  });

  it('clientes, configurações e vínculos iguais ao DemoSeeder', async () => {
    const db = getDb();
    const rows = await db
      .select({
        name: clients.name,
        primary: clients.brandColors,
        deadline: clientSettings.approvalDeadlineHours,
        autoPublish: clientSettings.autoPublishOnApproval,
        approvalRequired: clientSettings.approvalRequired,
        minApprovals: clientSettings.minApprovals,
      })
      .from(clients)
      .innerJoin(clientSettings, eq(clientSettings.clientId, clients.id))
      .orderBy(asc(clients.id));
    expect(rows).toEqual([
      {
        name: 'Acme Café',
        primary: { primary: '#B45309' },
        deadline: 24,
        autoPublish: false,
        approvalRequired: true,
        minApprovals: 1,
      },
      {
        name: 'Bonsai Studio',
        primary: { primary: '#0F766E' },
        deadline: 48,
        autoPublish: true,
        approvalRequired: true,
        minApprovals: 1,
      },
    ]);

    const links = await db
      .select({
        email: users.email,
        client: clients.name,
        role: clientUser.role,
        primary: clientUser.isPrimaryContact,
      })
      .from(clientUser)
      .innerJoin(users, eq(users.id, clientUser.userId))
      .innerJoin(clients, eq(clients.id, clientUser.clientId))
      .orderBy(asc(clientUser.id));
    expect(links).toEqual(
      expect.arrayContaining([
        { email: 'gestor@agencia.test', client: 'Acme Café', role: 'gestor', primary: false },
        { email: 'gestor@agencia.test', client: 'Bonsai Studio', role: 'gestor', primary: false },
        { email: 'criador@agencia.test', client: 'Acme Café', role: 'criador', primary: false },
        { email: 'criador@agencia.test', client: 'Bonsai Studio', role: 'criador', primary: false },
        { email: 'aprovador@acme.test', client: 'Acme Café', role: 'client_admin', primary: true },
        {
          email: 'leitor@bonsai.test',
          client: 'Bonsai Studio',
          role: 'client_viewer',
          primary: true,
        },
      ]),
    );
    expect(links.some((link) => link.email === DEMO_USERS.owner.email)).toBe(false);
  });

  it('o token da conta de demonstração fica cifrado', async () => {
    const accounts = await getDb().select().from(socialAccounts);
    for (const account of accounts) {
      expect(account.accessToken?.startsWith('v1.')).toBe(true);
      expect(decryptSecret(account.accessToken ?? '')).toMatch(/^IGQdemo/);
    }
  });

  it('os comentários do seed têm ulid próprio (ESPEC-FASE-5, frente V; migration 0019)', async () => {
    const { rows } = await getPool().query<{ ulid: string | null }>(
      'select ulid from comments order by id',
    );
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.ulid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    }
    expect(new Set(rows.map((row) => row.ulid)).size).toBe(rows.length);
  });

  it('rodar de novo reaplica papel e vínculo alterados, sem mexer em nome e senha', async () => {
    const db = getDb();
    await db
      .update(users)
      .set({ role: RoleName.Criador, name: 'Gabriel Renomeado' })
      .where(eq(users.email, DEMO_USERS.gestor.email));
    await getPool().query("update client_user set role = 'criador' where role = 'gestor'");

    await seedDemo();

    const [gestor] = await db.select().from(users).where(eq(users.email, DEMO_USERS.gestor.email));
    expect(gestor?.role).toBe(RoleName.Gestor);
    expect(gestor?.name).toBe('Gabriel Renomeado');
    const { rows } = await getPool().query<{ total: number }>(
      "select count(*)::int as total from client_user where role = 'gestor'",
    );
    expect(rows[0]?.total).toBe(2);
  });
});
