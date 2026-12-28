import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appOperationRefusedMessage,
  DATABASE_ACCESS_TEXT,
  MIGRATE_COMMAND,
} from '@/server/db/access-errors';
import { getDb, getPool } from '@/server/db/client';
import {
  APPEND_ONLY_TABLES,
  ensureRuntimeRole,
  RUNTIME_GROUP_ROLE,
  RuntimeRoleError,
  runtimeGrantsInPlace,
} from '@/server/db/runtime-role';
import {
  clients,
  commercialEvents,
  financeEntries,
  financeEvents,
  financePayments,
  galleryEvents,
  quotes,
} from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import { CLI_TEXT, EXIT, runCli } from '@/server/modules/cli/commands';
import {
  contractDocumentKey,
  quoteDocumentKey,
  verifyCommercialTrail,
} from '@/server/modules/commercial/events';
import { registerPayment } from '@/server/modules/finance/payments';
import { enterGallery } from '@/server/modules/galleries/access';
import { closeGallery } from '@/server/modules/galleries/actions/lifecycle';
import { setSelected, submitSelection } from '@/server/modules/galleries/actions/selection';
import { purgeGalleryMedia } from '@/server/modules/galleries/retention';
import { deleteClientData } from '@/server/modules/lgpd/actions/delete-client-data';
import {
  FinanceDirection,
  FinanceEventSource,
  FinanceEventType,
  GalleryEventKind,
  LeadStatus,
  RoleName,
} from '@/shared/enums';
import { FINANCE_ERASED_CLIENT_LABEL } from '@/shared/finance-view';
import { anonymizedEntryDescription, FINANCE_LGPD_TEXT } from '@/shared/rules/finance-lgpd';
import { contextFor, TEST_META } from '../../helpers/auth';
import {
  type ContractBundle,
  createContract,
  createLead,
  createQuote,
  createQuoteAcceptance,
  createQuoteVersion,
  createSentQuote,
  TEST_CPF,
} from '../../helpers/commercial';
import { acceptedQuote, contractWorld, signedContract } from '../../helpers/contract-flow';
import { quoteIdent, resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createGallerySubmission,
  createMediaAsset,
  createPost,
  createUser,
} from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import {
  createApprovalGuest,
  createClientComplianceProfile,
  createContentIdea,
  createImageConsent,
  createImageConsentPostTakedown,
  createMaterialRequest,
  createMaterialRequestItem,
  createPostComplianceCheck,
  linkImageConsentMedia,
} from '../../helpers/fase5';
import {
  createFinanceAccount,
  createFinanceEntry,
  createFinanceEvent,
  createFinanceInvoice,
  createFinancePayment,
} from '../../helpers/finance';
import { paymentInput } from '../../helpers/finance-core';
import { sqlState } from '../../helpers/locks';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Papel de runtime do banco (C15-03, passo C16): o `migrate.js` garante, com a conexão do dono, um
 * papel só de leitura e escrita para o DATABASE_URL. Com ele o app grava e lê normalmente, mas não
 * desliga gatilho (`session_replication_role`, `alter table … disable trigger`), não esvazia
 * tabela, não cria tabela e não apaga prova. Os papéis do teste têm nome único (os papéis são do
 * servidor inteiro, não do banco do teste) e saem no fim.
 */

setupTemporaryStorage('rj-c16-papel-');

const tag = `${process.pid}_${randomBytes(3).toString('hex')}`;
const createdRoles: string[] = [];

function urlFor(user: string, password: string): string {
  const url = new URL(getEnv().DATABASE_URL);
  url.username = encodeURIComponent(user);
  url.password = encodeURIComponent(password);
  return url.toString();
}

async function connectAs(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

async function refusedWith(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(sqlState(error), (error as Error).message).toBe(code);
    return;
  }
  throw new Error(`esperava o erro ${code}`);
}

describe('papel de runtime do banco (ensureRuntimeRole)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  afterAll(async () => {
    for (const role of createdRoles) {
      await getPool()
        .query(`drop role if exists ${quoteIdent(role)}`)
        .catch(() => undefined);
    }
  });

  it('cria o papel só com DML: lê e grava, mas não desliga gatilho, não esvazia tabela, não cria tabela e não apaga prova', async () => {
    const world = await contractWorld();
    const quote = await acceptedQuote(world);
    const user = `rjt_app_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));

    const outcome = await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    expect(outcome).toEqual({ separated: true, role: user, created: true });

    const app = await connectAs(runtimeUrl);
    try {
      const role = await app.query<{ rolsuper: boolean; member: boolean }>(
        `select rolsuper, pg_has_role(current_user, $1, 'member') as member
           from pg_roles where rolname = current_user`,
        [RUNTIME_GROUP_ROLE],
      );
      expect(role.rows[0]).toEqual({ rolsuper: false, member: true });

      // O que o app faz: ler, gravar, avançar sequência (o importador usa setval).
      const read = await app.query('select title from quotes where id = $1', [quote.id]);
      expect(read.rowCount).toBe(1);
      await app.query(`update quotes set title = 'Título pelo papel do app' where id = $1`, [
        quote.id,
      ]);
      await app.query(
        `select setval(pg_get_serial_sequence('quotes', 'id'), (select max(id) from quotes))`,
      );
      await app.query('select 1 from drizzle.__drizzle_migrations limit 1');

      // O que a revisão fez com o superusuário e o papel do app não consegue mais.
      await refusedWith(app.query('set session_replication_role = replica'), '42501');
      await refusedWith(app.query('alter table commercial_events disable trigger user'), '42501');
      await refusedWith(app.query('truncate commercial_events'), '42501');
      await refusedWith(app.query('create table sonda_c16 (id int)'), '42501');
      // As tabelas só de inclusão nem chegam ao gatilho: o papel não tem DELETE nelas (AUD-01).
      await refusedWith(
        app.query('delete from commercial_events where document_key = $1', [
          quoteDocumentKey(quote.ulid),
        ]),
        '42501',
      );
      await refusedWith(
        app.query('delete from quote_acceptances where quote_id = $1', [quote.id]),
        '42501',
      );
      // O documento numerado continua protegido pelo gatilho (0011).
      await refusedWith(app.query('delete from quotes where id = $1', [quote.id]), 'P0001');
    } finally {
      await app.end();
    }
    const [row] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(row?.title).toBe('Título pelo papel do app');
    expect(
      (
        await getDb()
          .select({ id: commercialEvents.id })
          .from(commercialEvents)
          .where(eq(commercialEvents.documentKey, quoteDocumentKey(quote.ulid)))
      ).length,
    ).toBeGreaterThan(0);
  });

  it('é idempotente e troca a senha; mesmo papel das migrations não é separação', async () => {
    const user = `rjt_app2_${tag}`;
    createdRoles.push(user);
    const first = urlFor(user, 'senha1senha1');
    expect(await ensureRuntimeRole(getEnv().DATABASE_URL, first)).toMatchObject({
      created: true,
    });
    const second = urlFor(user, 'senha2senha2');
    expect(await ensureRuntimeRole(getEnv().DATABASE_URL, second)).toEqual({
      separated: true,
      role: user,
      created: false,
    });
    const app = await connectAs(second);
    await app.end();

    expect(await ensureRuntimeRole(getEnv().DATABASE_URL, getEnv().DATABASE_URL)).toEqual({
      separated: false,
      reason: 'same_role',
    });
  });

  // FINAL-04: cada poder de administração sozinho (o superusuário não leva os outros atributos)
  // e o dono de tabela no esquema public. V11-03: o membro do papel dono de uma tabela do public
  // (com herança, como na sonda da revisão, ou só com SET ROLE) e o papel com CREATE no banco.
  // VV11-03: CREATE num esquema que já existe (o `drizzle`, da sonda S4a) e o membro só com SET ROLE
  // do dono de um esquema. VV11-05: o membro só com SET ROLE do dono do banco (a sonda S4b). O papel
  // tem senha para que um ALTER ROLE em silêncio apareça também na senha, além dos atributos, do
  // grupo, das tabelas, do CREATE no banco e nos esquemas. `reason` é um trecho da mensagem da
  // recusa esperada: como uma recusa pode cobrir a outra (o membro do dono do banco também é membro
  // do dono do esquema public), cada caso confere que quem recusou foi a sua.
  it.each([
    {
      power: 'SUPERUSER',
      slug: 'super',
      attribute: 'rolsuper',
      reason: 'poderes de administração',
    },
    {
      power: 'CREATEROLE',
      slug: 'crole',
      attribute: 'rolcreaterole',
      reason: 'poderes de administração',
    },
    {
      power: 'CREATEDB',
      slug: 'cdb',
      attribute: 'rolcreatedb',
      reason: 'poderes de administração',
    },
    {
      power: 'BYPASSRLS',
      slug: 'bypass',
      attribute: 'rolbypassrls',
      reason: 'poderes de administração',
    },
    {
      power: 'REPLICATION',
      slug: 'repl',
      attribute: 'rolreplication',
      reason: 'poderes de administração',
    },
    {
      power: 'dono de tabela no public',
      slug: 'dono',
      attribute: 'owner',
      reason: 'poderes de administração',
    },
    {
      power: 'membro do papel dono das tabelas',
      slug: 'membro',
      attribute: 'member',
      reason: 'pertence ao papel dono das tabelas',
    },
    {
      power: 'membro do papel dono das tabelas só com SET ROLE',
      slug: 'setrole',
      attribute: 'member-noinherit',
      reason: 'pertence ao papel dono das tabelas',
    },
    {
      power: 'CREATE no banco',
      slug: 'createdb',
      attribute: 'create-database',
      reason: '(CREATE no banco)',
    },
    // O dono do banco que tirou o CREATE de si (sem isso, a recusa do CREATE já pegaria): ainda
    // pode dá-lo de volta.
    {
      power: 'dono do banco',
      slug: 'dbowner',
      attribute: 'database-owner',
      reason: 'é o dono do banco',
    },
    {
      power: 'membro do dono do banco só com SET ROLE',
      slug: 'dbsetrole',
      attribute: 'database-owner-setrole',
      reason: 'é o dono do banco',
    },
    {
      power: 'CREATE no esquema drizzle',
      slug: 'schema',
      attribute: 'create-schema',
      reason: 'pode criar objetos no esquema "drizzle"',
    },
    {
      power: 'membro do dono de um esquema só com SET ROLE',
      slug: 'schowner',
      attribute: 'schema-owner-setrole',
      reason: 'pode criar objetos no esquema "zz_esquema_',
    },
  ] as const)(
    'papel do DATABASE_URL que já existe com poder de administração ($power) não é rebaixado em silêncio: RuntimeRoleError e o papel fica como estava',
    async ({ power, slug, attribute, reason }) => {
      const user = `rjt_adm_${slug}_${tag}`;
      createdRoles.push(user);
      const table = `zz_dono_${tag}`;
      const tableOwner = `rjt_dono_${slug}_${tag}`;
      const schema = `zz_esquema_${tag}`;
      const role = quoteIdent(user);
      const [current] = (
        await getPool().query<{ name: string; owner: string }>(
          `select current_database() as name, pg_get_userbyid(d.datdba) as owner
             from pg_database d where d.datname = current_database()`,
        )
      ).rows;
      const database = quoteIdent(current?.name ?? '');
      if (attribute === 'owner') {
        await getPool().query(`create role ${role} login password 'senha-antiga-1'`);
        await getPool().query(`create table ${quoteIdent(table)} (id int)`);
        await getPool().query(`alter table ${quoteIdent(table)} owner to ${role}`);
      } else if (attribute === 'member' || attribute === 'member-noinherit') {
        // O dono é outro papel (o login não é dono de nada); o login só pertence a ele.
        createdRoles.push(tableOwner);
        await getPool().query(`create role ${quoteIdent(tableOwner)} nologin`);
        await getPool().query(`create table ${quoteIdent(table)} (id int)`);
        await getPool().query(
          `alter table ${quoteIdent(table)} owner to ${quoteIdent(tableOwner)}`,
        );
        await getPool().query(`create role ${role} login password 'senha-antiga-1'`);
        await getPool().query(
          `grant ${quoteIdent(tableOwner)} to ${role}${
            attribute === 'member-noinherit' ? ' with inherit false, set true' : ''
          }`,
        );
      } else if (attribute === 'create-database') {
        await getPool().query(`create role ${role} login password 'senha-antiga-1'`);
        await getPool().query(`grant create on database ${database} to ${role}`);
      } else if (attribute === 'database-owner') {
        await getPool().query(`create role ${role} login password 'senha-antiga-1'`);
        await getPool().query(`alter database ${database} owner to ${role}`);
        await getPool().query(`revoke create, temporary on database ${database} from ${role}`);
      } else if (attribute === 'database-owner-setrole') {
        // O dono do banco é outro papel, sem login; o login só pertence a ele, sem herança.
        createdRoles.push(tableOwner);
        await getPool().query(`create role ${quoteIdent(tableOwner)} nologin`);
        await getPool().query(`alter database ${database} owner to ${quoteIdent(tableOwner)}`);
        await getPool().query(`create role ${role} login password 'senha-antiga-1'`);
        await getPool().query(
          `grant ${quoteIdent(tableOwner)} to ${role} with inherit false, set true`,
        );
      } else if (attribute === 'create-schema') {
        await getPool().query(`create role ${role} login password 'senha-antiga-1'`);
        await getPool().query(`grant create on schema drizzle to ${role}`);
      } else if (attribute === 'schema-owner-setrole') {
        // Um esquema de outro papel (sem tabela do public): o login só pertence ao dono, sem
        // herança, e com SET ROLE cria função e gatilho nele.
        createdRoles.push(tableOwner);
        await getPool().query(`create role ${quoteIdent(tableOwner)} nologin`);
        await getPool().query(
          `create schema ${quoteIdent(schema)} authorization ${quoteIdent(tableOwner)}`,
        );
        await getPool().query(`create role ${role} login password 'senha-antiga-1'`);
        await getPool().query(
          `grant ${quoteIdent(tableOwner)} to ${role} with inherit false, set true`,
        );
      } else {
        await getPool().query(`create role ${role} login password 'senha-antiga-1' ${power}`);
      }
      const snapshot = async () =>
        (
          await getPool().query<Record<string, unknown>>(
            `select r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls, r.rolreplication,
                  r.rolcanlogin, r.rolinherit, a.rolpassword,
                  coalesce((select array_agg(g.rolname::text order by g.rolname)
                              from pg_auth_members m join pg_roles g on g.oid = m.roleid
                             where m.member = r.oid), '{}') as groups,
                  coalesce((select array_agg(c.relname::text order by c.relname) from pg_class c
                             where c.relowner = r.oid
                               and c.relnamespace = 'public'::regnamespace), '{}') as owned,
                  has_database_privilege(r.oid, current_database(), 'CREATE') as create_database,
                  has_database_privilege(r.oid, current_database(), 'TEMP') as temp,
                  (select d.datdba = r.oid from pg_database d
                    where d.datname = current_database()) as owns_database,
                  coalesce((select array_agg(n.nspname::text order by n.nspname)
                              from pg_namespace n
                             where has_schema_privilege(r.oid, n.oid, 'CREATE')), '{}')
                    as create_schemas
             from pg_roles r join pg_authid a on a.oid = r.oid
            where r.rolname = $1`,
            [user],
          )
        ).rows[0];
      try {
        const before = await snapshot();
        if (attribute === 'owner') {
          expect(before?.owned).toEqual([table]);
        } else if (attribute === 'member' || attribute === 'member-noinherit') {
          expect(before).toMatchObject({ owned: [], groups: [tableOwner] });
        } else if (attribute === 'create-database') {
          expect(before).toMatchObject({ owned: [], groups: [], create_database: true });
        } else if (attribute === 'database-owner') {
          expect(before).toMatchObject({
            owns_database: true,
            create_database: false,
            temp: false,
          });
        } else if (attribute === 'database-owner-setrole' || attribute === 'schema-owner-setrole') {
          // Só a ligação ao dono, sem herança: nenhum privilégio dele chega ao login.
          expect(before).toMatchObject({
            owned: [],
            groups: [tableOwner],
            owns_database: false,
            create_database: false,
            create_schemas: [],
          });
        } else if (attribute === 'create-schema') {
          expect(before).toMatchObject({
            owned: [],
            groups: [],
            create_database: false,
            create_schemas: ['drizzle'],
          });
        } else {
          // Só o poder testado: a guarda tem de pegar cada um sozinho.
          const powers = [
            'rolsuper',
            'rolcreaterole',
            'rolcreatedb',
            'rolbypassrls',
            'rolreplication',
          ];
          expect(powers.filter((name) => before?.[name] === true)).toEqual([attribute]);
        }
        const outcome = await ensureRuntimeRole(
          getEnv().DATABASE_URL,
          urlFor(user, 'senha-nova-22'),
        ).then(
          (value) => value,
          (error: unknown) => error,
        );
        expect(outcome).toBeInstanceOf(RuntimeRoleError);
        expect((outcome as Error).message).toContain(reason);
        expect((outcome as Error).message).not.toContain('senha-nova-22');
        expect(await snapshot()).toEqual(before);
      } finally {
        await getPool().query(`drop table if exists ${quoteIdent(table)}`);
        await getPool().query(`drop schema if exists ${quoteIdent(schema)}`);
        if (attribute === 'create-database') {
          await getPool().query(`revoke create on database ${database} from ${role}`);
        }
        if (attribute === 'create-schema') {
          await getPool().query(`revoke create on schema drizzle from ${role}`);
        }
        if (attribute === 'database-owner' || attribute === 'database-owner-setrole') {
          await getPool().query(
            `alter database ${database} owner to ${quoteIdent(current?.owner ?? '')}`,
          );
          await getPool().query(`revoke all on database ${database} from ${role}`);
        }
        if (attribute === 'database-owner-setrole') {
          await getPool().query(
            `revoke all on database ${database} from ${quoteIdent(tableOwner)}`,
          );
        }
      }
    },
  );

  it('AUD-01: sem TEMP no banco e sem UPDATE/DELETE nas tabelas só de inclusão, o gatilho de tabela temporária não roda e a trilha fica; a cascata da exclusão LGPD continua', async () => {
    const world = await contractWorld();
    const quote = await acceptedQuote(world);
    const key = quoteDocumentKey(quote.ulid);
    const user = `rjt_aud01_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    // A próxima subida (migrate.js de novo) refaz o GRANT em bloco: os REVOKEs têm de voltar junto.
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);

    const app = await connectAs(runtimeUrl);
    try {
      const privileges = await app.query<{ temp: boolean; createPublic: boolean }>(
        `select has_database_privilege(current_user, current_database(), 'TEMP') as temp,
                has_schema_privilege(current_user, 'public', 'CREATE') as "createPublic"`,
      );
      expect(privileges.rows[0]).toEqual({ temp: false, createPublic: false });
      for (const { table, revoke } of APPEND_ONLY_TABLES) {
        const row = await app.query<{ ins: boolean; upd: boolean; del: boolean }>(
          `select has_table_privilege(current_user, $1, 'INSERT') as ins,
                  has_table_privilege(current_user, $1, 'UPDATE') as upd,
                  has_table_privilege(current_user, $1, 'DELETE') as del`,
          [table],
        );
        expect(row.rows[0], table).toEqual({ ins: true, upd: revoke === 'delete', del: false });
      }

      // A sonda da auditoria: tabela temporária com gatilho que apaga aceite e trilha.
      await refusedWith(app.query('create temp table zz_gatilho (quote_id bigint)'), '42501');
      await refusedWith(
        app.query(`create function pg_temp.zz_apaga() returns trigger language plpgsql as $$
           begin delete from quote_acceptances where quote_id = new.quote_id; return null; end $$`),
        '42501',
      );
      await refusedWith(
        app.query('update commercial_events set actor_label = $2 where document_key = $1', [
          key,
          'outro',
        ]),
        '42501',
      );
      await refusedWith(app.query('delete from finance_events'), '42501');
      await refusedWith(app.query('delete from finance_payments'), '42501');
    } finally {
      await app.end();
    }
    const counts = async () => ({
      events: Number(
        (
          await getPool().query<{ n: string }>(
            'select count(*)::text as n from commercial_events where document_key = $1',
            [key],
          )
        ).rows[0]?.n,
      ),
      acceptances: Number(
        (
          await getPool().query<{ n: string }>(
            'select count(*)::text as n from quote_acceptances where quote_id = $1',
            [quote.id],
          )
        ).rows[0]?.n,
      ),
    });
    expect(await counts()).toEqual({ events: 7, acceptances: 1 });
    expect((await verifyCommercialTrail(getDb(), key)).ok).toBe(true);

    // A exclusão LGPD do cliente pelo papel do app: as chaves estrangeiras apagam em cascata
    // como o dono da tabela, então o REVOKE não a impede.
    const [row] = await getDb()
      .select({ clientId: quotes.clientId })
      .from(quotes)
      .where(eq(quotes.id, quote.id));
    const eraser = await connectAs(runtimeUrl);
    try {
      await eraser.query('delete from clients where id = $1', [row?.clientId]);
    } finally {
      await eraser.end();
    }
    expect(await counts()).toEqual({ events: 0, acceptances: 0 });
  });

  it('AUD-02: o papel do app não anula o número do contrato assinado nem do orçamento aceito para depois apagá-los', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    const user = `rjt_aud02_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const app = await connectAs(runtimeUrl);
    try {
      await refusedWith(
        app.query('update contracts set number_seq = null where ulid = $1', [signed.contractUlid]),
        'P0001',
      );
      await refusedWith(
        app.query(
          'update quotes set number_seq = null, number_year = null where id = (select quote_id from contracts where ulid = $1)',
          [signed.contractUlid],
        ),
        'P0001',
      );
      await refusedWith(
        app.query('delete from contracts where ulid = $1', [signed.contractUlid]),
        'P0001',
      );
    } finally {
      await app.end();
    }
    const left = await getPool().query<{ n: string }>(
      `select count(*)::text as n from contract_signers s
         join contract_versions v on v.id = s.contract_version_id
         join contracts c on c.id = v.contract_id
        where c.ulid = $1 and s.signed_at is not null`,
      [signed.contractUlid],
    );
    expect(Number(left.rows[0]?.n)).toBe(2);
  });

  it('VER-03: o papel do app não tira o documento numerado do dono (cliente, contato, orçamento, aceite) nem apaga o contato convertido para levar o contrato assinado em cascata', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    const [signedQuote] = (
      await getPool().query<{ id: string }>(
        'select quote_id as id from contracts where ulid = $1',
        [signed.contractUlid],
      )
    ).rows;
    // Os descartáveis: cliente e contato que o papel do app pode apagar (o contato não virou
    // cliente; o cliente não tem nada), um orçamento em rascunho e um aceite de outro orçamento.
    const throwaway = await createClient({ name: 'Cliente descartável' });
    const openLead = await createLead();
    const draft = await createQuote({ clientId: world.client.id });
    const other = await createSentQuote({ clientId: throwaway.id });
    const otherAcceptance = await createQuoteAcceptance({
      quote: other.quote,
      version: other.version,
    });
    // V11-01: um rascunho apagável (sem número) com versão e aceite, do mesmo cliente do contrato.
    // Trocar só o aceite do contrato assinado pelo dele e apagar o rascunho levava o contrato em
    // cascata (quote_acceptance_id é ON DELETE CASCADE) junto com a trilha. A versão é congelada
    // porque, desde a 0016, o aceite só é gravado com a versão enviada do próprio orçamento.
    const draftWithAcceptance = await createQuote({ clientId: world.client.id });
    const draftVersion = await createQuoteVersion({ quote: draftWithAcceptance, frozen: true });
    const draftAcceptance = await createQuoteAcceptance({
      quote: draftWithAcceptance,
      version: draftVersion.version,
    });
    // Contato que virou cliente, com o orçamento numerado e aceito (lead_id e client_id) e o
    // contrato numerado com a assinatura do contratante.
    const convertedClient = await createClient({ name: 'Clínica Convertida' });
    const convertedLead = await createLead({
      status: LeadStatus.Converted,
      convertedClientId: convertedClient.id,
      convertedAt: new Date(),
    });
    const leadQuote = await createSentQuote({
      leadId: convertedLead.id,
      clientId: convertedClient.id,
    });
    const leadAcceptance = await createQuoteAcceptance({
      quote: leadQuote.quote,
      version: leadQuote.version,
    });
    const leadContract = await createContract({
      quote: leadQuote.quote,
      acceptance: leadAcceptance,
      columns: { numberYear: 2026, numberSeq: 9001 },
    });
    await getPool().query(
      `update contract_signers set status = 'signed', signed_at = now() where id = $1`,
      [leadContract.signers[1]?.id],
    );
    // Orçamento numerado só do contato não convertido (sem cliente) e um do contato convertido que
    // já tem outro cliente: o cliente só entra pela conversão, e quem já tem cliente não troca.
    const leadOnly = await createSentQuote({ leadId: openLead.id });
    // O de outro cliente é dado anterior à 0015: hoje a numeração recusa o orçamento com contato e
    // cliente que não é o do contato (V11-04), mas um banco antigo pode ter um. Numerado aqui com os
    // gatilhos desligados (superusuário, session_replication_role), como estaria antes.
    const strayQuote = await createQuote({ leadId: convertedLead.id, clientId: throwaway.id });
    await createQuoteVersion({ quote: strayQuote, frozen: true });
    const legacy = await getPool().connect();
    try {
      await legacy.query('begin');
      await legacy.query('set local session_replication_role = replica');
      await legacy.query(
        `update quotes set status = 'sent', number_year = 2026, number_seq = 9002, sent_at = now()
          where id = $1`,
        [strayQuote.id],
      );
      await legacy.query('commit');
    } finally {
      legacy.release();
    }
    const stray = { quote: strayQuote };

    // O contrato assinado, a trilha dele e o aceite a que aponta: nada disso pode mudar.
    const trailOf = async (contractUlid: string) =>
      (
        await getPool().query<{ contracts: string; events: string; acceptance: string | null }>(
          `select (select count(*) from contracts where ulid = $1)::text as contracts,
                  (select count(*) from commercial_events e join contracts c on c.id = e.contract_id
                    where c.ulid = $1)::text as events,
                  (select quote_acceptance_id::text from contracts where ulid = $1) as acceptance`,
          [contractUlid],
        )
      ).rows[0];
    const signedTrail = await trailOf(signed.contractUlid);
    expect(signedTrail).toMatchObject({ contracts: '1' });
    expect(Number(signedTrail?.events)).toBeGreaterThan(0);

    const user = `rjt_ver03_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const app = await connectAs(runtimeUrl);
    try {
      // O orçamento aceito e o contrato assinado não vão para o cliente descartável.
      await refusedWith(
        app.query('update quotes set client_id = $2 where id = $1', [
          signedQuote?.id,
          throwaway.id,
        ]),
        'P0001',
      );
      await refusedWith(
        app.query('update contracts set client_id = $2 where ulid = $1', [
          signed.contractUlid,
          throwaway.id,
        ]),
        'P0001',
      );
      // Nem para um contato que o app apaga (o orçamento iria junto pela chave lead_id).
      await refusedWith(
        app.query('update quotes set lead_id = $2 where id = $1', [signedQuote?.id, openLead.id]),
        'P0001',
      );
      await refusedWith(
        app.query('update quotes set lead_id = null where id = $1', [leadQuote.quote.id]),
        'P0001',
      );
      // O contrato não troca de orçamento nem de aceite (rascunho apagável, aceite de outro).
      await refusedWith(
        app.query('update contracts set quote_id = $2 where ulid = $1', [
          signed.contractUlid,
          draft.id,
        ]),
        'P0001',
      );
      await refusedWith(
        app.query('update contracts set quote_id = $2, quote_acceptance_id = $3 where ulid = $1', [
          signed.contractUlid,
          other.quote.id,
          otherAcceptance.id,
        ]),
        'P0001',
      );
      // Só o aceite (o quote_id fica): a recusa do quote_id não pega, a do aceite tem de pegar.
      await refusedWith(
        app.query('update contracts set quote_acceptance_id = $2 where ulid = $1', [
          signed.contractUlid,
          draftAcceptance.id,
        ]),
        'P0001',
      );
      // O orçamento do contato convertido não muda de cliente, e o contato convertido não sai
      // sozinho nem troca de cliente (sairia com o cliente descartável).
      await refusedWith(
        app.query('update quotes set client_id = $2 where id = $1', [
          leadQuote.quote.id,
          throwaway.id,
        ]),
        'P0001',
      );
      await refusedWith(
        app.query('update quotes set client_id = $2 where id = $1', [
          leadOnly.quote.id,
          throwaway.id,
        ]),
        'P0001',
      );
      await refusedWith(
        app.query('update quotes set client_id = $2 where id = $1', [
          stray.quote.id,
          convertedClient.id,
        ]),
        'P0001',
      );
      await refusedWith(
        app.query('delete from commercial_leads where id = $1', [convertedLead.id]),
        'P0001',
      );
      await refusedWith(
        app.query('update commercial_leads set converted_client_id = $2 where id = $1', [
          convertedLead.id,
          throwaway.id,
        ]),
        'P0001',
      );
      // Orçamento sem número (rascunho) continua livre, e o app apaga o que é dele apagar: o
      // rascunho com aceite sai (o aceite vai junto, na cascata) e o contrato assinado fica.
      await app.query('update quotes set client_id = $2 where id = $1', [draft.id, throwaway.id]);
      await app.query('delete from clients where id = $1', [throwaway.id]);
      await app.query('delete from commercial_leads where id = $1', [openLead.id]);
      expect(
        (await app.query('delete from quotes where id = $1', [draftWithAcceptance.id])).rowCount,
      ).toBe(1);
    } finally {
      await app.end();
    }
    expect(
      await getPool().query('select 1 from quote_acceptances where id = $1', [draftAcceptance.id]),
    ).toMatchObject({ rowCount: 0 });
    expect(await trailOf(signed.contractUlid)).toEqual(signedTrail);
    expect(
      (await verifyCommercialTrail(getDb(), contractDocumentKey(signed.contractUlid))).ok,
    ).toBe(true);
    const signedLeft = await getPool().query<{ ulid: string; signed: string }>(
      `select c.ulid, count(s.id) filter (where s.signed_at is not null)::text as signed
         from contracts c
         join contract_versions v on v.contract_id = c.id
         left join contract_signers s on s.contract_version_id = v.id
        where c.ulid = any($1::text[])
        group by c.ulid order by c.ulid`,
      [[signed.contractUlid, leadContract.contract.ulid]],
    );
    expect(Object.fromEntries(signedLeft.rows.map((row) => [row.ulid, row.signed]))).toEqual({
      [signed.contractUlid]: '2',
      [leadContract.contract.ulid]: '1',
    });
    const [kept] = await getDb()
      .select({ clientId: quotes.clientId, leadId: quotes.leadId })
      .from(quotes)
      .where(eq(quotes.id, leadQuote.quote.id));
    expect(kept).toEqual({ clientId: convertedClient.id, leadId: convertedLead.id });
  });

  it('V11-04: o documento só recebe número com as ligações coerentes (no envio e no INSERT já numerado): orçamento com contato e cliente só com o contato convertido para esse cliente; contrato só do aceite do orçamento numerado do mesmo cliente', async () => {
    const client = await createClient({ name: 'Clínica Numerada' });
    const other = await createClient({ name: 'Outro Cliente' });
    const openLead = await createLead();
    const convertedLead = await createLead({
      status: LeadStatus.Converted,
      convertedClientId: client.id,
      convertedAt: new Date(),
    });
    // Rascunhos de orçamento: o da sonda B (cliente + contato que não virou esse cliente), o do
    // contato convertido para o cliente e o só do contato.
    const mixed = await createQuote({ clientId: client.id, leadId: openLead.id });
    const converted = await createQuote({ clientId: client.id, leadId: convertedLead.id });
    const leadOnly = await createQuote({ leadId: openLead.id });
    // O orçamento numerado e aceito do cliente; um rascunho apagável com aceite; outro orçamento
    // numerado e aceito (o aceite dele não é do primeiro). O contrato rascunho nasce do primeiro.
    const sent = await createSentQuote({ clientId: client.id });
    const sentAcceptance = await createQuoteAcceptance({
      quote: sent.quote,
      version: sent.version,
    });
    // A versão do rascunho é congelada: desde a 0016 o aceite só é gravado com a versão enviada do
    // próprio orçamento; o que a numeração recusa aqui é o orçamento sem número.
    const draft = await createQuote({ clientId: client.id });
    const draftVersion = await createQuoteVersion({ quote: draft, frozen: true });
    const draftAcceptance = await createQuoteAcceptance({
      quote: draft,
      version: draftVersion.version,
    });
    const second = await createSentQuote({ clientId: client.id });
    const secondAcceptance = await createQuoteAcceptance({
      quote: second.quote,
      version: second.version,
    });
    const contract = await createContract({ quote: sent.quote, acceptance: sentAcceptance });

    const user = `rjt_v1104_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const app = await connectAs(runtimeUrl);
    const numberQuote = (id: number, seq: number) =>
      app.query(
        `update quotes set status = 'sent', number_year = 2026, number_seq = $2, sent_at = now()
          where id = $1`,
        [id, seq],
      );
    const numberContract = (set: string, params: unknown[]) =>
      app.query(
        `update contracts set ${set}${set === '' ? '' : ', '}number_year = 2026, number_seq = 9301
          where id = $1`,
        [contract.contract.id, ...params],
      );
    try {
      // Orçamento: cliente + contato que não virou esse cliente não é numerado, nem no INSERT.
      await refusedWith(numberQuote(mixed.id, 9201), 'P0001');
      await refusedWith(
        app.query(
          `insert into quotes (ulid, client_id, lead_id, title, status, number_year, number_seq)
           values ('01JV11ORCAMENTOINSERT00000', $1, $2, 'Inserido numerado', 'sent', 2026, 9202)`,
          [client.id, openLead.id],
        ),
        'P0001',
      );
      // Contrato: aceite de outro orçamento, outro cliente, orçamento rascunho com o aceite dele
      // (direto ou em dois passos: o rascunho é livre, a numeração confere) e INSERT já numerado.
      await refusedWith(numberContract('quote_acceptance_id = $2', [secondAcceptance.id]), 'P0001');
      await refusedWith(numberContract('client_id = $2', [other.id]), 'P0001');
      await refusedWith(
        numberContract('quote_id = $2, quote_acceptance_id = $3', [draft.id, draftAcceptance.id]),
        'P0001',
      );
      await app.query(
        'update contracts set quote_id = $2, quote_acceptance_id = $3 where id = $1',
        [contract.contract.id, draft.id, draftAcceptance.id],
      );
      await refusedWith(numberContract('', []), 'P0001');
      await app.query(
        'update contracts set quote_id = $2, quote_acceptance_id = $3 where id = $1',
        [contract.contract.id, sent.quote.id, sentAcceptance.id],
      );
      await refusedWith(
        app.query(
          `insert into contracts (ulid, client_id, quote_id, quote_acceptance_id, title, status,
                                  number_year, number_seq)
           values ('01JV11CONTRATOINSERT000000', $1, $2, $3, 'Inserido numerado', 'draft', 2026, 9302)`,
          [client.id, draft.id, draftAcceptance.id],
        ),
        'P0001',
      );
      // O que o fluxo legítimo faz continua: orçamento do contato convertido para o cliente, só do
      // contato e só do cliente; o contrato do aceite do orçamento numerado do mesmo cliente.
      await numberQuote(converted.id, 9203);
      await numberQuote(leadOnly.id, 9204);
      await numberContract('', []);
    } finally {
      await app.end();
    }
    const numbered = await getPool().query<{ id: string; seq: number | null }>(
      'select id::text, number_seq as seq from quotes where id = any($1::bigint[]) order by id',
      [[mixed.id, converted.id, leadOnly.id]],
    );
    expect(numbered.rows.map((row) => row.seq)).toEqual([null, 9203, 9204]);
    const [after] = (
      await getPool().query<{ seq: number | null; quote: string; acceptance: string }>(
        `select number_seq as seq, quote_id::text as quote, quote_acceptance_id::text as acceptance
           from contracts where id = $1`,
        [contract.contract.id],
      )
    ).rows;
    expect(after).toEqual({
      seq: 9301,
      quote: String(sent.quote.id),
      acceptance: String(sentAcceptance.id),
    });
  });

  it('VV11-01: o aceite só é gravado com a versão enviada (congelada) do próprio orçamento e o contrato só é numerado com esse aceite: apagar um rascunho ou uma versão rascunho não leva o contrato numerado e assinado', async () => {
    const client = await createClient({ name: 'Clínica do Aceite' });
    // O orçamento numerado (sem aceite: quem grava é o papel do app, como na sonda S1) e um rascunho
    // apagável do mesmo cliente, com uma versão em rascunho e outra congelada.
    const sent = await createSentQuote({ clientId: client.id });
    const draft = await createQuote({ clientId: client.id });
    const draftFrozen = await createQuoteVersion({ quote: draft, frozen: true });
    const draftOpen = await createQuoteVersion({ quote: draft, version: 2 });
    // Aceites anteriores à 0016 (o gatilho novo não os viu), gravados com os gatilhos desligados
    // pelo superusuário: o de outro orçamento numerado com a versão congelada de um rascunho e o de
    // um terceiro com uma versão rascunho dele mesmo. Cada um com o contrato rascunho que o usa.
    const legacyOther = await createSentQuote({ clientId: client.id });
    const legacyDraft = await createQuote({ clientId: client.id });
    const legacyDraftFrozen = await createQuoteVersion({ quote: legacyDraft, frozen: true });
    const legacyOwn = await createSentQuote({ clientId: client.id });
    const legacyOwnOpen = await createQuoteVersion({ quote: legacyOwn.quote, version: 2 });
    const legacyAcceptances: number[] = [];
    const legacy = await getPool().connect();
    try {
      await legacy.query('begin');
      await legacy.query('set local session_replication_role = replica');
      for (const [ulid, quoteId, versionId] of [
        ['01JVV11ACEITEANTIGOOUTRO00', legacyOther.quote.id, legacyDraftFrozen.version.id],
        ['01JVV11ACEITEANTIGOPROPRIO', legacyOwn.quote.id, legacyOwnOpen.version.id],
      ] as const) {
        const inserted = await legacy.query<{ id: string }>(
          `insert into quote_acceptances (ulid, quote_id, quote_version_id, channel, signer_name,
             signer_document, signer_document_kind, accepted_at, content_sha256, consent_version,
             consent_texts, event_hash)
           values ($1, $2, $3, 'link', 'Ana Souza', $4, 'cpf', now(), 'aa', 'aceite-v1', '{}', md5($1))
           returning id`,
          [ulid, quoteId, versionId, TEST_CPF],
        );
        legacyAcceptances.push(Number(inserted.rows[0]?.id));
      }
      await legacy.query('commit');
    } finally {
      legacy.release();
    }
    const legacyContractOther = await createContract({
      quote: legacyOther.quote,
      acceptance: { id: legacyAcceptances[0] ?? 0 },
    });
    const legacyContractOwn = await createContract({
      quote: legacyOwn.quote,
      acceptance: { id: legacyAcceptances[1] ?? 0 },
    });

    const user = `rjt_vv1101_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const app = await connectAs(runtimeUrl);
    const insertAcceptance = (ulid: string, quoteId: number, versionId: number) =>
      app.query<{ id: string }>(
        `insert into quote_acceptances (ulid, quote_id, quote_version_id, channel, signer_name,
           signer_document, signer_document_kind, accepted_at, content_sha256, consent_version,
           consent_texts, event_hash)
         values ($1, $2, $3, 'link', 'Ana Souza', $4, 'cpf', now(), 'aa', 'aceite-v1', '{}', md5($1))
         returning id`,
        [ulid, quoteId, versionId, TEST_CPF],
      );
    let acceptanceId = 0;
    let signed: ContractBundle | undefined;
    let extraVersionId = 0;
    try {
      // Sonda S1b: a versão rascunho que o app põe no próprio orçamento numerado.
      const extra = await app.query<{ id: string }>(
        `insert into quote_versions (ulid, quote_id, version, status, title, contratante, conditions,
                                     subtotal_cents, total_once_cents)
         select '01JVV11VERSAORASCUNHO00099', quote_id, 99, 'draft', title, contratante, conditions,
                subtotal_cents, total_once_cents
           from quote_versions where id = $1 returning id`,
        [sent.version.id],
      );
      extraVersionId = Number(extra.rows[0]?.id);
      // O aceite do orçamento numerado não entra com a versão de outro orçamento (o rascunho, em
      // rascunho — sonda S1 — ou congelada) nem com uma versão rascunho dele (sonda S1b).
      await refusedWith(
        insertAcceptance('01JVV11ACEITERASCUNHOABERT', sent.quote.id, draftOpen.version.id),
        'P0001',
      );
      await refusedWith(
        insertAcceptance('01JVV11ACEITERASCUNHOCONGE', sent.quote.id, draftFrozen.version.id),
        'P0001',
      );
      await refusedWith(
        insertAcceptance('01JVV11ACEITEVERSAOABERTA0', sent.quote.id, extraVersionId),
        'P0001',
      );
      // O contrato rascunho com um aceite anterior à 0016 assim não recebe número.
      for (const contract of [legacyContractOther, legacyContractOwn]) {
        await refusedWith(
          app.query(
            `update contracts set number_year = 2026, number_seq = $2, status = 'awaiting_signatures'
              where id = $1`,
            [contract.contract.id, 9400 + contract.contract.id],
          ),
          'P0001',
        );
      }
      // O que o fluxo legítimo faz continua: o aceite da versão enviada do próprio orçamento e o
      // contrato numerado com ele.
      acceptanceId = Number(
        (await insertAcceptance('01JVV11ACEITEVERSAOENVIADA', sent.quote.id, sent.version.id))
          .rows[0]?.id,
      );
      signed = await createContract({ quote: sent.quote, acceptance: { id: acceptanceId } });
      await app.query(
        `update contracts set number_year = 2026, number_seq = 9401, status = 'awaiting_signatures'
          where id = $1`,
        [signed.contract.id],
      );
      await getPool().query(
        `update contract_signers set status = 'signed', signed_at = now()
          where contract_version_id = $1`,
        [signed.version.id],
      );
      // O rascunho e a versão rascunho continuam apagáveis, e o contrato assinado fica.
      expect((await app.query('delete from quotes where id = $1', [draft.id])).rowCount).toBe(1);
      expect(
        (await app.query('delete from quote_versions where id = $1', [extraVersionId])).rowCount,
      ).toBe(1);
    } finally {
      await app.end();
    }
    const left = await getPool().query<{
      number: number | null;
      signed: string;
      acceptance: string;
    }>(
      `select c.number_seq as number,
              (select count(*) from contract_signers s join contract_versions v
                  on v.id = s.contract_version_id
                where v.contract_id = c.id and s.signed_at is not null)::text as signed,
              (select count(*) from quote_acceptances a where a.id = c.quote_acceptance_id)::text
                as acceptance
         from contracts c where c.id = $1`,
      [signed?.contract.id],
    );
    expect(left.rows).toEqual([{ number: 9401, signed: '2', acceptance: '1' }]);
    const legacyLeft = await getPool().query<{ seq: number | null }>(
      'select number_seq as seq from contracts where id = any($1::bigint[]) order by id',
      [[legacyContractOther.contract.id, legacyContractOwn.contract.id]],
    );
    expect(legacyLeft.rows).toEqual([{ seq: null }, { seq: null }]);
    // A cláusula do UPDATE: o `quote_acceptances_guard` (0009) já prende `quote_version_id`, então a
    // prova desliga só ele, como o dono, numa transação desfeita.
    const conn = await getPool().connect();
    try {
      await conn.query('begin');
      await conn.query('alter table quote_acceptances disable trigger quote_acceptances_guard');
      await refusedWith(
        conn.query('update quote_acceptances set quote_version_id = $2 where id = $1', [
          acceptanceId,
          legacyOther.version.id,
        ]),
        'P0001',
      );
    } finally {
      await conn.query('rollback');
      conn.release();
    }
  });

  it('V11-02: o papel do app não anonimiza título nem desfaz a anonimização (a porta do recebimento: anonimizar o título do cliente vivo, reescrever o recebimento com a marca da exclusão e devolver o título), e o título anonimizado não volta atrás nem para o dono', async () => {
    const live = await createClient({ name: 'Cliente Vivo' });
    const recorder = await createUser({ role: RoleName.Admin });
    const entry = await createFinanceEntry({ clientId: live.id });
    const payment = await createFinancePayment({
      entry,
      columns: {
        note: 'Pago em espécie, recibo 123',
        recordedBy: recorder.id,
        voidedAt: new Date(),
        voidReason: 'Estorno pedido por escrito',
        voidedBy: recorder.id,
      },
    });
    // Título que a exclusão de outro cliente deixou anonimizado, com o recebimento dele.
    const anonymized = await createFinanceEntry({ clientId: null, anonymizedAt: new Date() });
    const anonymizedPayment = await createFinancePayment({
      entry: anonymized,
      columns: { voidedAt: new Date(), voidReason: FINANCE_LGPD_TEXT.redactedReason },
    });
    const snapshot = async () =>
      (
        await getPool().query<Record<string, unknown>>(
          `select e.id::text as entry, e.client_id::text as client, e.anonymized_at::text as anonymized,
                  p.note, p.recorded_by::text as recorded_by, p.voided_by::text as voided_by,
                  p.void_reason
             from finance_payments p join finance_entries e on e.id = p.entry_id
            where p.id = any($1::bigint[]) order by p.id`,
          [[payment.id, anonymizedPayment.id]],
        )
      ).rows;
    const before = await snapshot();

    const user = `rjt_v1102_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const app = await connectAs(runtimeUrl);
    try {
      // Cada tentativa numa transação com a marca da exclusão (que o app consegue pôr), desfeita.
      const withMark = async (statements: Array<[string, unknown[]]>) => {
        await app.query('begin');
        try {
          await app.query(`select set_config('recjota.finance_erase_client', $1, true)`, [
            live.ulid,
          ]);
          for (const [statement, params] of statements) {
            await app.query(statement, params);
          }
        } finally {
          await app.query('rollback');
        }
      };
      // A sonda A inteira: para no primeiro passo (o app não anonimiza o título do cliente vivo).
      await refusedWith(
        withMark([
          [
            'update finance_entries set anonymized_at = now(), client_id = null where id = $1',
            [entry.id],
          ],
          [
            `update finance_payments set note = null, recorded_by = null, voided_by = null,
                    void_reason = 'Erro de digitação' where id = $1`,
            [payment.id],
          ],
          [
            'update finance_entries set anonymized_at = null, client_id = $2 where id = $1',
            [entry.id, live.id],
          ],
        ]),
        'P0001',
      );
      await refusedWith(
        app.query('update finance_entries set anonymized_at = now() where id = $1', [entry.id]),
        'P0001',
      );
      // Com a marca, o recebimento do cliente vivo não muda; nem o do título já anonimizado.
      await refusedWith(
        withMark([
          [
            `update finance_payments set note = null, void_reason = 'Erro de digitação'
              where id = $1`,
            [payment.id],
          ],
        ]),
        'P0001',
      );
      await refusedWith(
        withMark([
          [
            `update finance_payments set void_reason = 'Texto forjado' where id = $1`,
            [anonymizedPayment.id],
          ],
        ]),
        'P0001',
      );
      // O título anonimizado não volta: nem a data muda, nem volta a vazio, nem ganha cliente.
      for (const statement of [
        'update finance_entries set anonymized_at = null where id = $1',
        `update finance_entries set anonymized_at = anonymized_at - interval '1 day' where id = $1`,
        'update finance_entries set client_id = $2 where id = $1',
        'update finance_entries set anonymized_at = null, client_id = $2 where id = $1',
      ]) {
        await refusedWith(
          app.query(
            statement,
            statement.includes('$2') ? [anonymized.id, live.id] : [anonymized.id],
          ),
          'P0001',
        );
      }
    } finally {
      await app.end();
    }
    // Nem o dono (o superusuário dos testes) desfaz a anonimização.
    await refusedWith(
      getPool().query(
        'update finance_entries set anonymized_at = null, client_id = $2 where id = $1',
        [anonymized.id, live.id],
      ),
      'P0001',
    );
    await refusedWith(
      getPool().query('update finance_entries set client_id = $2 where id = $1', [
        anonymized.id,
        live.id,
      ]),
      'P0001',
    );
    expect(await snapshot()).toEqual(before);
    expect(before[0]).toMatchObject({
      client: String(live.id),
      anonymized: null,
      note: 'Pago em espécie, recibo 123',
      void_reason: 'Estorno pedido por escrito',
    });
  });

  it('VV11-02: título com recebimento ou nota não troca direto de um cliente para outro (nem no mesmo UPDATE que tira ou põe a nota); sem recebimento nem nota, e de cliente para nulo, segue livre', async () => {
    const live = await createClient({ name: 'Cliente Vivo' });
    const other = await createClient({ name: 'Outro Cliente' });
    // Os títulos que a exclusão LGPD guarda e anonimiza: a receber com recebimento (sonda S3), a
    // receber só com nota e a pagar com pagamento. E um a receber sem nada (o app pode apagá-lo).
    const paid = await createFinanceEntry({
      clientId: live.id,
      notes: 'Observação do cliente vivo',
    });
    const payment = await createFinancePayment({
      entry: paid,
      columns: { note: 'Recibo 777 do cliente vivo' },
    });
    const invoice = await createFinanceInvoice({ clientId: live.id });
    const invoiced = await createFinanceEntry({ clientId: live.id, invoiceId: invoice.id });
    const payable = await createFinanceEntry({
      clientId: live.id,
      direction: FinanceDirection.Payable,
    });
    await createFinancePayment({ entry: payable });
    const bare = await createFinanceEntry({ clientId: live.id });
    const snapshot = async () =>
      (
        await getPool().query<Record<string, unknown>>(
          `select e.id::text as entry, e.client_id::text as client, e.anonymized_at::text as anonymized,
                  e.invoice_id::text as invoice, e.notes, e.counterparty_name,
                  (select string_agg(coalesce(p.note, '-'), ',' order by p.id)
                     from finance_payments p where p.entry_id = e.id) as payment_notes
             from finance_entries e where e.id = any($1::bigint[]) order by e.id`,
          [[paid.id, invoiced.id, payable.id, bare.id]],
        )
      ).rows;
    const before = await snapshot();

    const user = `rjt_vv1102_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const app = await connectAs(runtimeUrl);
    try {
      // A sonda S3: o cliente descartável do app.
      const throwaway = Number(
        (
          await app.query<{ id: string }>(
            `insert into clients (ulid, name) values ('01JVV11CLIENTEDESCARTAVEL0', 'Descartável')
             returning id`,
          )
        ).rows[0]?.id,
      );
      for (const entry of [paid, invoiced, payable]) {
        await refusedWith(
          app.query('update finance_entries set client_id = $2 where id = $1', [
            entry.id,
            throwaway,
          ]),
          'P0001',
        );
      }
      // Cada lado da nota sozinho, no mesmo UPDATE da troca de cliente: tirar a nota do título que
      // a tem (só a checagem de OLD.invoice_id recusa) e pôr a nota no título sem nota nem
      // recebimento (só a de NEW.invoice_id recusa). A guarda olha só a troca direta, de um cliente
      // para outro: a rota pelo cliente nulo não é recusada pelo banco (PENDENCIAS, VVV-01).
      await refusedWith(
        app.query('update finance_entries set client_id = $2, invoice_id = null where id = $1', [
          invoiced.id,
          throwaway,
        ]),
        'P0001',
      );
      await refusedWith(
        app.query('update finance_entries set client_id = $2, invoice_id = $3 where id = $1', [
          bare.id,
          throwaway,
          invoice.id,
        ]),
        'P0001',
      );
      // Sem recebimento nem nota, o título passa (o app já pode apagá-lo); o a receber sem cliente
      // e sem anonimização faz o CHECK recusar o DELETE do descartável, e de volta ao cliente sai.
      expect(
        (
          await app.query('update finance_entries set client_id = $2 where id = $1', [
            bare.id,
            throwaway,
          ])
        ).rowCount,
      ).toBe(1);
      await refusedWith(app.query('delete from clients where id = $1', [throwaway]), '23514');
      await app.query('update finance_entries set client_id = $2 where id = $1', [
        bare.id,
        live.id,
      ]);
      expect((await app.query('delete from clients where id = $1', [throwaway])).rowCount).toBe(1);
    } finally {
      await app.end();
    }
    // Nem o dono troca o cliente do título com recebimento; anular o cliente do a pagar (o que a
    // exclusão faz com ele) continua.
    await refusedWith(
      getPool().query('update finance_entries set client_id = $2 where id = $1', [
        paid.id,
        other.id,
      ]),
      'P0001',
    );
    expect(await snapshot()).toEqual(before);
    expect(before[0]).toMatchObject({
      client: String(live.id),
      anonymized: null,
      notes: 'Observação do cliente vivo',
      payment_notes: payment.note,
    });
    await getPool().query('update finance_entries set client_id = null where id = $1', [
      payable.id,
    ]);
  });

  it('VER-01: a exclusão LGPD pelo papel do app (clients:erase e a tela) exclui o cliente com contrato assinado, título com recebimento e histórico do financeiro, e limpa só o histórico dele', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ownerCtx = await contextFor(owner);
    // Cliente da CLI: contrato assinado, título a receber com recebimento e histórico no financeiro.
    const world = await contractWorld();
    await signedContract(world);
    const cliClient = world.client;
    const cliEntry = await createFinanceEntry({ clientId: cliClient.id });
    const cliPayment = await createFinancePayment({
      entry: cliEntry,
      columns: { note: 'Pago por Ana Souza, CPF 529.982.247-25' },
    });
    // V11-02: quem anonimiza o título e limpa o recebimento é o banco, no DELETE do cliente. Um
    // título com recebimento estornado (com observação e motivo escritos à mão), um cancelado com
    // recebimento estornado e motivo, e um em aberto sem recebimento (sai).
    const cliVoidedEntry = await createFinanceEntry({
      clientId: cliClient.id,
      notes: 'Combinado por telefone com Ana Souza',
      jobLabel: 'Ensaio da Ana',
    });
    const cliVoidedPayment = await createFinancePayment({
      entry: cliVoidedEntry,
      settle: false,
      columns: {
        note: 'Comprovante enviado por ana@clinica.test',
        voidedAt: new Date(),
        voidReason: 'Devolvido para Ana Souza, CPF 529.982.247-25',
      },
    });
    const cliCanceledEntry = await createFinanceEntry({
      clientId: cliClient.id,
      status: 'canceled',
      canceledAt: new Date(),
      cancelReason: 'Ana Souza desistiu',
    });
    await createFinancePayment({
      entry: cliCanceledEntry,
      settle: false,
      columns: { voidedAt: new Date(), voidReason: 'Estorno a pedido da Ana' },
    });
    const cliOpenEntry = await createFinanceEntry({ clientId: cliClient.id });
    const cliEvent = await createFinanceEvent({
      entityUlid: cliEntry.ulid,
      clientUlid: cliClient.ulid,
      event: FinanceEventType.Created,
      reason: 'Combinado com Ana Souza',
      actorLabel: 'Ana Souza',
      actorUserUlid: '01JPESSOADOCLIENTE00000000',
      source: FinanceEventSource.Portal,
    });
    // Cliente da tela: título com recebimento e histórico.
    const screenClient = await createClient({ name: 'Ótica da Tela' });
    const screenEntry = await createFinanceEntry({ clientId: screenClient.id });
    await createFinancePayment({ entry: screenEntry });
    const screenEvent = await createFinanceEvent({
      entityUlid: screenEntry.ulid,
      clientUlid: screenClient.ulid,
      reason: 'Motivo escrito à mão',
    });
    // O histórico de outro cliente não pode mudar.
    const other = await createClient({ name: 'Outro Cliente' });
    const otherEvent = await createFinanceEvent({
      clientUlid: other.ulid,
      reason: 'Motivo do outro cliente',
    });

    const user = `rjt_ver01_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);

    vi.stubEnv('DATABASE_URL', runtimeUrl);
    resetEnvCache();
    const out: string[] = [];
    const err: string[] = [];
    let code: number;
    try {
      code = await runCli(
        ['clients:erase', cliClient.ulid, `--confirmar=${cliClient.name}`, '--contratos-baixados'],
        { out: (text) => out.push(text), err: (text) => err.push(text), ask: null },
        { now: () => new Date('2026-12-24T10:00:00Z'), logger: captureLogger().logger },
      );
      await deleteClientData(ownerCtx, screenClient.ulid, { confirmacao: screenClient.name });
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
    expect({ code, err }).toEqual({ code: EXIT.ok, err: [] });

    const remaining = await getDb()
      .select({ id: clients.id })
      .from(clients)
      .where(eq(clients.ulid, cliClient.ulid));
    expect(remaining).toEqual([]);
    expect(
      await getDb().select({ id: clients.id }).from(clients).where(eq(clients.id, screenClient.id)),
    ).toEqual([]);
    // O recebimento fica (retenção fiscal), sem a observação.
    const [payment] = await getDb()
      .select()
      .from(financePayments)
      .where(eq(financePayments.id, cliPayment.id));
    expect(payment).toMatchObject({ note: null, principalCents: cliPayment.principalCents });
    // Os títulos com recebimento (também o estornado e o cancelado) ficam anonimizados pelo banco,
    // com os textos do app; o estorno fica, com o motivo trocado pelo texto padrão; o em aberto sai.
    const kept = await getPool().query<{
      id: string;
      client_id: string | null;
      anonymized: boolean;
      counterparty_name: string | null;
      description: string;
      category: string;
      notes: string | null;
      job_label: string | null;
      cancel_reason: string | null;
    }>(
      `select e.id::text, e.client_id::text, e.anonymized_at is not null as anonymized,
              e.counterparty_name, e.description, c.name as category, e.notes, e.job_label,
              e.cancel_reason
         from finance_entries e join finance_categories c on c.id = e.category_id
        where e.id = any($1::bigint[]) order by e.id`,
      [[cliEntry.id, cliVoidedEntry.id, cliCanceledEntry.id, cliOpenEntry.id]],
    );
    expect(kept.rows.map((row) => row.id)).toEqual(
      [cliEntry.id, cliVoidedEntry.id, cliCanceledEntry.id].map(String),
    );
    for (const row of kept.rows) {
      expect(row).toMatchObject({
        client_id: null,
        anonymized: true,
        counterparty_name: FINANCE_ERASED_CLIENT_LABEL,
        description: anonymizedEntryDescription(row.category),
        notes: null,
        job_label: null,
      });
    }
    expect(kept.rows[2]?.cancel_reason).toBe(FINANCE_LGPD_TEXT.redactedReason);
    const [voided] = await getDb()
      .select()
      .from(financePayments)
      .where(eq(financePayments.id, cliVoidedPayment.id));
    expect(voided).toMatchObject({ note: null, voidReason: FINANCE_LGPD_TEXT.redactedReason });
    expect(voided?.voidedAt).not.toBeNull();
    // O histórico dos dois perde o cliente, o motivo escrito e a pessoa do portal; valores ficam.
    const events = await getDb().select().from(financeEvents);
    const byId = new Map(events.map((row) => [row.id, row]));
    expect(byId.get(cliEvent.id)).toMatchObject({
      clientUlid: null,
      reason: FINANCE_LGPD_TEXT.redactedReason,
      actorLabel: FINANCE_LGPD_TEXT.erasedPersonLabel,
      actorUserUlid: null,
      entityUlid: cliEntry.ulid,
      after: cliEvent.after,
    });
    expect(byId.get(screenEvent.id)).toMatchObject({
      clientUlid: null,
      reason: FINANCE_LGPD_TEXT.redactedReason,
    });
    expect(byId.get(otherEvent.id)).toMatchObject({
      clientUlid: other.ulid,
      reason: 'Motivo do outro cliente',
    });
    // O `client_erased` de cada um guarda o ULID (como a linha de auditoria da exclusão).
    expect(
      events
        .filter((row) => row.event === FinanceEventType.ClientErased)
        .map((row) => row.clientUlid)
        .sort(),
    ).toEqual([cliClient.ulid, screenClient.ulid].sort());
  });

  it('VER-01: o papel do app não reescreve o histórico do financeiro por fora da exclusão: sem UPDATE (nem com a marca da exclusão), sem chamar a função do gatilho e sem trocar o ULID do cliente', async () => {
    const mine = await createClient({ name: 'Cliente da Marca' });
    const other = await createClient({ name: 'Outro Cliente' });
    const mineEvent = await createFinanceEvent({ clientUlid: mine.ulid, reason: 'Motivo meu' });
    const otherEvent = await createFinanceEvent({ clientUlid: other.ulid, reason: 'Motivo dele' });
    const user = `rjt_ver01b_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);

    const app = await connectAs(runtimeUrl);
    try {
      const attempt = async (sql: string, params: unknown[]) => {
        await app.query('begin');
        try {
          await app.query(`select set_config('recjota.finance_erase_client', $1, true)`, [
            mine.ulid,
          ]);
          await app.query(sql, params);
        } finally {
          await app.query('rollback');
        }
      };
      // Com a marca do próprio cliente: nem o texto livre, nem o vínculo, nem os valores.
      await refusedWith(
        attempt('update finance_events set client_ulid = null, reason = $2 where id = $1', [
          mineEvent.id,
          'apagado',
        ]),
        '42501',
      );
      await refusedWith(
        attempt(`update finance_events set after = '{"amountCents": 1}'::jsonb where id = $1`, [
          mineEvent.id,
        ]),
        '42501',
      );
      // Com a marca de um cliente, o evento de outro.
      await refusedWith(
        attempt('update finance_events set client_ulid = null where id = $1', [otherEvent.id]),
        '42501',
      );
      // A função do gatilho não é chamável pelo app.
      await refusedWith(app.query('select finance_erase_client_events()'), '42501');
      // O ULID do cliente não muda (sem isso: troca o ULID do vivo, cria outro com o antigo e o
      // apaga, e o gatilho da exclusão limparia o histórico de quem continua no sistema).
      await refusedWith(
        app.query('update clients set ulid = $2 where id = $1', [
          other.id,
          '01JULIDTROCADO000000000000',
        ]),
        'P0001',
      );
      await refusedWith(
        app.query(
          `insert into clients (ulid, name, timezone, status) values ($1, 'Cópia', 'America/Sao_Paulo', 'active')`,
          [other.ulid],
        ),
        '23505',
      );
    } finally {
      await app.end();
    }
    const events = await getDb().select().from(financeEvents);
    expect(events.map((row) => ({ id: row.id, ulid: row.clientUlid, reason: row.reason }))).toEqual(
      expect.arrayContaining([
        { id: mineEvent.id, ulid: mine.ulid, reason: 'Motivo meu' },
        { id: otherEvent.id, ulid: other.ulid, reason: 'Motivo dele' },
      ]),
    );
  });

  it('VER-01: com as permissões do papel em dia, o 42501 não manda rodar o migrate: diz que é erro do sistema e pede o chamado com o comando que falhou', async () => {
    const user = `rjt_ver01c_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const app = await connectAs(runtimeUrl);
    try {
      expect(await runtimeGrantsInPlace(app)).toBe(true);
    } finally {
      await app.end();
    }
    // Uma permissão que o papel não tem de propósito (como o UPDATE em finance_events do VER-01),
    // com o resto das permissões em dia: aqui, o SELECT em posts que o posts:due lê.
    await getPool().query(`revoke select on posts from ${quoteIdent(RUNTIME_GROUP_ROLE)}`);
    vi.stubEnv('DATABASE_URL', runtimeUrl);
    resetEnvCache();
    const out: string[] = [];
    const err: string[] = [];
    const log = captureLogger();
    let code: number;
    try {
      code = await runCli(
        ['posts:due'],
        { out: (text) => out.push(text), err: (text) => err.push(text), ask: null },
        { now: () => new Date('2026-12-24T10:00:00Z'), logger: log.logger },
      );
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
      await getPool().query(`grant select on posts to ${quoteIdent(RUNTIME_GROUP_ROLE)}`);
    }
    expect(code).toBe(EXIT.failed);
    const text = err.join('\n');
    expect(text).toBe(appOperationRefusedMessage('posts:due'));
    expect(text).toContain('posts:due');
    expect(text).toContain('suporte');
    expect(text).not.toContain(DATABASE_ACCESS_TEXT.appPermission);
    expect(text).not.toMatch(/\bRode docker compose run/);
    expect(text).not.toContain('erro inesperado');
  });

  it('AUD-08: com o grupo já criado, não tenta o CREATE ROLE (que gravaria um ERROR no log do Postgres a cada subida)', async () => {
    const user = `rjt_aud08_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const statements: string[] = [];
    const original = pg.Client.prototype.query;
    const recorder = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
      this: pg.Client,
      ...args: unknown[]
    ) {
      if (typeof args[0] === 'string') {
        statements.push(args[0]);
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args) as never;
    });
    try {
      await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    } finally {
      recorder.mockRestore();
    }
    expect(statements.some((sql) => /create role "recjota_runtime"/i.test(sql))).toBe(false);
    expect(statements.some((sql) => /create role/i.test(sql))).toBe(false);
    expect(statements.some((sql) => /revoke temporary on database/i.test(sql))).toBe(true);
  });

  it('SEC-01: DATABASE_URL com senha que quebra a URL dá RuntimeRoleError sem a senha, antes de conectar', async () => {
    for (const url of [
      'postgres://app_recjota:Segredo/Barra1@127.0.0.1:54329/recjota',
      'postgres://app_recjota:Segredo%zzPct1@127.0.0.1:54329/recjota',
    ]) {
      const failure = await ensureRuntimeRole(getEnv().DATABASE_URL, url).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(RuntimeRoleError);
      expect((failure as Error).message).toContain('APP_DB_PASSWORD');
      expect((failure as Error).message).not.toContain('Segredo');
      expect(JSON.stringify(failure)).not.toContain('Segredo');
    }
  });

  it('AUD-06/UPG-03: a CLI com o papel do app sem permissão (backup restaurado antes do migrate) ou recusado manda rodar o serviço migrate', async () => {
    const user = `rjt_semgrant_${tag}`;
    createdRoles.push(user);
    const password = randomBytes(12).toString('hex');
    await getPool().query(
      `create role ${quoteIdent(user)} login password '${password}' nosuperuser nocreatedb nocreaterole`,
    );
    const run = async (url: string, ...argv: string[]) => {
      vi.stubEnv('DATABASE_URL', url);
      resetEnvCache();
      const out: string[] = [];
      const err: string[] = [];
      const log = captureLogger();
      const code = await runCli(
        argv,
        { out: (text) => out.push(text), err: (text) => err.push(text), ask: null },
        { now: () => new Date('2026-12-24T10:00:00Z'), logger: log.logger },
      );
      return { code, out, err, log };
    };
    try {
      const noGrant = await run(urlFor(user, password), 'posts:due');
      expect(noGrant.code).toBe(EXIT.failed);
      expect(noGrant.err.join('\n')).toBe(DATABASE_ACCESS_TEXT.appPermission);
      expect(noGrant.err.join('\n')).not.toContain('erro inesperado');

      const missingRole = await run(urlFor(`rjt_inexistente_${tag}`, 'x1'), 'posts:due');
      expect(missingRole.code).toBe(EXIT.failed);
      expect(missingRole.err.join('\n')).toBe(DATABASE_ACCESS_TEXT.appRole);

      // UPG-02: num Postgres novo (servidor perdido) o papel do app ainda não existe; o
      // posts:before-restore diz que não há como guardar a lista, como no banco que não existe.
      const before = await run(
        urlFor(`rjt_inexistente_${tag}`, 'x1'),
        'posts:before-restore',
        '--desde=recjota-20261224-005633.sql.gz',
      );
      expect(before.code).toBe(EXIT.failed);
      const text = before.err.join('\n');
      expect(text).toContain(CLI_TEXT.noList);
      expect(text).toContain('num Postgres novo');
      expect(text).toContain(MIGRATE_COMMAND);
      expect(text).not.toContain('erro inesperado');
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
  });

  it('Fase 5 (F0): o papel do app não apaga conferência CFM nem altera ou apaga a retirada de post; a retirada nunca é travada com FOR UPDATE', async () => {
    const client = await createClient();
    const post = await createPost({ clientId: client.id, state: 'published' });
    const confirmed = await createPostComplianceCheck({ post, state: 'confirmed' });
    const draft = await createPostComplianceCheck({ post });
    const consent = await createImageConsent({ clientId: client.id });
    const takedown = await createImageConsentPostTakedown({ consent, post });
    const otherPost = await createPost({ clientId: client.id, state: 'published' });

    const user = `rjt_f5f0_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const app = await connectAs(runtimeUrl);
    try {
      // Conferência: só de inclusão para apagar; o rascunho ainda muda (UPDATE fica).
      await refusedWith(
        app.query('delete from post_compliance_checks where id = $1', [confirmed.id]),
        '42501',
      );
      await refusedWith(
        app.query('delete from post_compliance_checks where id = $1', [draft.id]),
        '42501',
      );
      await app.query(
        'update post_compliance_checks set answers = \'{"v":1}\'::jsonb where id = $1',
        [draft.id],
      );
      // A confirmada não muda nem com UPDATE permitido: o gatilho recusa.
      await refusedWith(
        app.query("update post_compliance_checks set content_sha256 = 'outro' where id = $1", [
          confirmed.id,
        ]),
        'P0001',
      );
      // Retirada: inclui, mas não altera nem apaga; nenhuma trava de linha (FOR UPDATE, FOR KEY
      // SHARE) é possível sem UPDATE — a exclusão LGPD (X1) não a põe na ordem de travas.
      await app.query(
        `insert into image_consent_post_takedowns
           (client_id, image_consent_id, post_id, acknowledged_by_name, acknowledged_at)
         values ($1, $2, $3, 'Gestor', now())`,
        [client.id, consent.id, otherPost.id],
      );
      await refusedWith(
        app.query(
          "update image_consent_post_takedowns set acknowledged_by_name = 'outro' where id = $1",
          [takedown.id],
        ),
        '42501',
      );
      await refusedWith(
        app.query('delete from image_consent_post_takedowns where id = $1', [takedown.id]),
        '42501',
      );
      for (const lock of ['for update', 'for no key update', 'for share', 'for key share']) {
        await refusedWith(
          app.query(`select id from image_consent_post_takedowns where id = $1 ${lock}`, [
            takedown.id,
          ]),
          '42501',
        );
      }
      // A conferência pode ser travada (o caso de uso trava o rascunho antes de confirmar).
      await app.query('begin');
      await app.query('select id from post_compliance_checks where id = $1 for update', [draft.id]);
      await app.query('rollback');
    } finally {
      await app.end();
    }
  });

  it('Fase 5 (F0): a exclusão LGPD pelo papel do app passa com conferências, termos (mídia e retirada), pauta, pedidos, perfil CFM e pessoas da aprovação', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ownerCtx = await contextFor(owner);
    const agent = await createUser({ role: RoleName.Gestor });
    const client = await createClient({ name: 'Clínica da Exclusão', settings: true });
    const post = await createPost({ clientId: client.id, state: 'published' });
    await createPostComplianceCheck({
      post,
      state: 'confirmed',
      confirmedBy: agent.id,
      createdBy: agent.id,
    });
    await createPostComplianceCheck({ post });
    const consent = await createImageConsent({ clientId: client.id, subjectName: 'Pessoa X' });
    const media = await createMediaAsset({ clientId: client.id });
    await linkImageConsentMedia({ consent, mediaAsset: media, createdBy: agent.id });
    await createImageConsentPostTakedown({ consent, post, acknowledgedBy: agent.id });
    await createContentIdea({ clientId: client.id, state: 'approved' });
    const request = await createMaterialRequest({ clientId: client.id, state: 'open' });
    await createMaterialRequestItem({ request });
    await createClientComplianceProfile({ clientId: client.id, bioCheckedBy: agent.id });
    await createApprovalGuest({ clientId: client.id, createdBy: agent.id });
    // Outro cliente com o mesmo tipo de dado: nada dele sai.
    const other = await createClient({ name: 'Outro Cliente' });
    const otherConsent = await createImageConsent({ clientId: other.id });
    const otherCheck = await createPostComplianceCheck({
      post: await createPost({ clientId: other.id }),
      state: 'confirmed',
    });

    const user = `rjt_f5f0e_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    vi.stubEnv('DATABASE_URL', runtimeUrl);
    resetEnvCache();
    try {
      await deleteClientData(ownerCtx, client.ulid, { confirmacao: client.name });
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }

    const count = async (table: string, clientId: number) =>
      Number(
        (
          await getPool().query<{ n: string }>(
            `select count(*)::text as n from ${quoteIdent(table)} where client_id = $1`,
            [clientId],
          )
        ).rows[0]?.n,
      );
    for (const table of [
      'post_compliance_checks',
      'image_consents',
      'image_consent_media',
      'image_consent_post_takedowns',
      'content_ideas',
      'material_requests',
      'material_request_items',
      'client_compliance_profiles',
      'approval_guests',
    ]) {
      expect(await count(table, client.id), table).toBe(0);
    }
    expect(await count('image_consents', other.id)).toBe(1);
    expect(await count('post_compliance_checks', other.id)).toBe(1);
    const { rows } = await getPool().query(
      'select id from image_consents where id = $1 union all select id from post_compliance_checks where id = $2',
      [otherConsent.id, otherCheck.id],
    );
    expect(rows).toHaveLength(2);
  });

  it('Fase 5 (F0): excluir a galeria pelo papel do app solta o título de extras pago (gallery_id e gallery_submission_id nulos); excluir o cliente anonimiza o título e também o solta', async () => {
    const client = await createClient();
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    const item = await createGalleryItem({ gallery });
    const submission = await createGallerySubmission({ gallery, items: [item] });
    const paid = await createFinanceEntry({
      clientId: client.id,
      galleryId: gallery.id,
      gallerySubmissionId: submission.id,
      description: 'Fotos extras — Ensaio',
    });
    await createFinancePayment({ entry: paid });

    // Segundo cliente: o título pago de extras dele é anonimizado na exclusão do cliente, e a
    // galeria sai em cascata depois (SET NULL num título já anonimizado).
    const erased = await createClient({ name: 'Cliente Excluído' });
    const erasedGallery = await createGallery({ clientId: erased.id, state: 'published' });
    const erasedEntry = await createFinanceEntry({
      clientId: erased.id,
      galleryId: erasedGallery.id,
      description: 'Fotos extras — Casamento',
    });
    await createFinancePayment({ entry: erasedEntry });

    const user = `rjt_f5f0g_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const app = await connectAs(runtimeUrl);
    try {
      await app.query('delete from galleries where id = $1', [gallery.id]);
      await app.query('delete from clients where id = $1', [erased.id]);
    } finally {
      await app.end();
    }
    const read = async (id: number) =>
      (
        await getPool().query<{
          gallery_id: string | null;
          gallery_submission_id: string | null;
          status: string;
          client_id: string | null;
          anonymized: boolean;
        }>(
          `select gallery_id, gallery_submission_id, status, client_id::text,
                  anonymized_at is not null as anonymized
             from finance_entries where id = $1`,
          [id],
        )
      ).rows[0];
    expect(await read(paid.id)).toEqual({
      gallery_id: null,
      gallery_submission_id: null,
      status: 'paid',
      client_id: String(client.id),
      anonymized: false,
    });
    expect(await read(erasedEntry.id)).toEqual({
      gallery_id: null,
      gallery_submission_id: null,
      status: 'paid',
      client_id: null,
      anonymized: true,
    });
  });
  it('Fase 5 (G2, B.2): pelo papel do app, a escolha com extras cria o título (número e histórico), o recebimento avisa "Extras pagas", apagar as fotos da galeria encerrada passa e a exclusão LGPD do cliente leva tudo', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ownerCtx = await contextFor(owner);
    const client = await createClient({ name: 'Clínica das Extras' });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'published',
      includedCount: 1,
      allowExtras: true,
      extraPriceCents: 4000,
      createdBy: owner.id,
    });
    const items = [
      await createGalleryItem({
        gallery,
        mediaAsset: await createMediaAsset({ clientId: client.id }),
      }),
      await createGalleryItem({
        gallery,
        mediaAsset: await createMediaAsset({ clientId: client.id }),
      }),
    ];
    const { token } = await createGalleryReviewer({ gallery, name: 'Dra. Bia Rocha' });
    const account = await createFinanceAccount();

    const user = `rjt_f5g2_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    vi.stubEnv('DATABASE_URL', runtimeUrl);
    resetEnvCache();
    try {
      const entered = await enterGallery(token as string, {}, { meta: TEST_META });
      if (entered.kind !== 'entered') throw new Error('deveria entrar');
      const access = {
        kind: 'link' as const,
        token: token as string,
        sessionValue: entered.cookie.value,
      };
      let version = 0;
      for (const item of items) {
        version = (await setSelected(access, { itemUlid: item.ulid, selected: 'on' })).summary
          .selectionVersion;
      }
      await submitSelection(
        access,
        { expectedSelectionVersion: String(version), acknowledgeExtras: 'on' },
        { meta: TEST_META },
      );
      const [entry] = await getDb()
        .select()
        .from(financeEntries)
        .where(eq(financeEntries.galleryId, gallery.id));
      if (entry === undefined) throw new Error('título das extras');
      expect(entry).toMatchObject({ status: 'open', amountCents: 4000 });
      expect(entry.code).not.toBeNull();
      await registerPayment(ownerCtx, paymentInput(entry, account));
      const [paid] = await getDb()
        .select()
        .from(financeEntries)
        .where(eq(financeEntries.id, entry.id));
      expect(paid?.status).toBe('paid');
      const paidEvents = await getDb()
        .select()
        .from(galleryEvents)
        .where(eq(galleryEvents.galleryId, gallery.id));
      expect(paidEvents.some((event) => event.kind === GalleryEventKind.ExtrasPaid)).toBe(true);

      await closeGallery(ownerCtx, { galleryUlid: gallery.ulid });
      const purged = await purgeGalleryMedia(ownerCtx, {
        galleryUlid: gallery.ulid,
        scope: 'all',
        confirmTitle: gallery.title,
      });
      expect(purged.outcome.deleted).toBe(2);

      await deleteClientData(ownerCtx, client.ulid, { confirmacao: client.name });
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
    const { rows } = await getPool().query<{ client_id: string | null; anonymized: boolean }>(
      `select client_id::text, anonymized_at is not null as anonymized from finance_entries where id in (
         select id from finance_entries where description like 'Fotos extras%')`,
    );
    // O título com recebimento fica, sem o cliente (anonimizado pela 0015).
    expect(rows).toEqual([{ client_id: null, anonymized: true }]);
    const galleriesLeft = await getPool().query('select id from galleries where client_id = $1', [
      client.id,
    ]);
    expect(galleriesLeft.rows).toHaveLength(0);
  });
});
