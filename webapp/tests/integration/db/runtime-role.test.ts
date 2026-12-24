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
  financeEvents,
  financePayments,
  quotes,
} from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import { CLI_TEXT, EXIT, runCli } from '@/server/modules/cli/commands';
import { quoteDocumentKey, verifyCommercialTrail } from '@/server/modules/commercial/events';
import { deleteClientData } from '@/server/modules/lgpd/actions/delete-client-data';
import { FinanceEventSource, FinanceEventType, LeadStatus, RoleName } from '@/shared/enums';
import { FINANCE_LGPD_TEXT } from '@/shared/rules/finance-lgpd';
import { contextFor } from '../../helpers/auth';
import {
  createContract,
  createLead,
  createQuote,
  createQuoteAcceptance,
  createSentQuote,
} from '../../helpers/commercial';
import { acceptedQuote, contractWorld, signedContract } from '../../helpers/contract-flow';
import { quoteIdent, resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import {
  createFinanceEntry,
  createFinanceEvent,
  createFinancePayment,
} from '../../helpers/finance';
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
  // e o dono de tabela no esquema public. O papel tem senha para que um ALTER ROLE em silêncio
  // apareça também na senha, além dos atributos, do grupo e das tabelas.
  it.each([
    { power: 'SUPERUSER', slug: 'super', attribute: 'rolsuper' },
    { power: 'CREATEROLE', slug: 'crole', attribute: 'rolcreaterole' },
    { power: 'CREATEDB', slug: 'cdb', attribute: 'rolcreatedb' },
    { power: 'BYPASSRLS', slug: 'bypass', attribute: 'rolbypassrls' },
    { power: 'REPLICATION', slug: 'repl', attribute: 'rolreplication' },
    { power: 'dono de tabela no public', slug: 'dono', attribute: null },
  ] as const)(
    'papel do DATABASE_URL que já existe com poder de administração ($power) não é rebaixado em silêncio: RuntimeRoleError e o papel fica como estava',
    async ({ power, slug, attribute }) => {
      const user = `rjt_adm_${slug}_${tag}`;
      createdRoles.push(user);
      const table = `zz_dono_${tag}`;
      const role = quoteIdent(user);
      if (attribute === null) {
        await getPool().query(`create role ${role} login password 'senha-antiga-1'`);
        await getPool().query(`create table ${quoteIdent(table)} (id int)`);
        await getPool().query(`alter table ${quoteIdent(table)} owner to ${role}`);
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
                               and c.relnamespace = 'public'::regnamespace), '{}') as owned
             from pg_roles r join pg_authid a on a.oid = r.oid
            where r.rolname = $1`,
            [user],
          )
        ).rows[0];
      try {
        const before = await snapshot();
        if (attribute === null) {
          expect(before?.owned).toEqual([table]);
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
        expect((outcome as Error).message).not.toContain('senha-nova-22');
        expect(await snapshot()).toEqual(before);
      } finally {
        await getPool().query(`drop table if exists ${quoteIdent(table)}`);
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
    const stray = await createSentQuote({ leadId: convertedLead.id, clientId: throwaway.id });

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
      // Orçamento sem número (rascunho) continua livre, e o app apaga o que é dele apagar.
      await app.query('update quotes set client_id = $2 where id = $1', [draft.id, throwaway.id]);
      await app.query('delete from clients where id = $1', [throwaway.id]);
      await app.query('delete from commercial_leads where id = $1', [openLead.id]);
    } finally {
      await app.end();
    }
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
});
