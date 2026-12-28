import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  clients,
  clientUser,
  commercialEvents,
  commercialLeads,
  MorphType,
  NotificationType,
  notifications,
  quotes,
  quoteVersions,
} from '@/server/db/schema';
import { getQueue, JobName, QueueName } from '@/server/jobs/queues';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { createClient as createClientAction } from '@/server/modules/clients/actions/create-client';
import { convertLeadToClient } from '@/server/modules/commercial/actions/convert-lead';
import { eraseLead, leadStorageFolder } from '@/server/modules/commercial/actions/erase-lead';
import {
  createLead,
  markLeadLost,
  reopenLead,
  requestLeadConversion,
  updateLead,
} from '@/server/modules/commercial/actions/leads';
import { chainEventOf } from '@/server/modules/commercial/events';
import { leadDetail, listLeads } from '@/server/modules/commercial/queries/leads';
import { getStorage } from '@/server/storage';
import { CommercialEventType, LeadStatus, QuoteStatus, RoleName } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { verifyChain } from '@/shared/rules/evidence';
import { contextFor } from '../../helpers/auth';
import {
  createLead as createLeadRow,
  createQuote,
  createQuoteVersion,
  TEST_CNPJ,
  testContratante,
} from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Contatos em negociação (ESPEC-FASES-2-4, G.2.2, G.2.3 e G.5.2; passo C4): cadastro com responsável
 * e e-mail único, alcance do gestor, perdido/reaberto, conversão em cliente pelo `insertClientRow`
 * (com os orçamentos levados junto, o acesso do responsável e a trilha), documento de outro cliente
 * (409), gestor sem `clients.create` (403, com o pedido aos donos) e a exclusão definitiva por ULID
 * (linhas, arquivos e fila).
 */

setupTemporaryStorage('rj-contatos-');

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  await obliterateQueues([QueueName.Mail]);
  resetFakeRequest();
});

function leadInput(overrides: Record<string, unknown> = {}) {
  return {
    contactName: 'Dr. Paulo Lima',
    organizationName: 'Clínica Sol',
    document: '',
    email: 'paulo@clinicasol.test',
    phone: '(81) 99999-0000',
    city: 'Recife/PE',
    source: 'Instagram',
    notes: 'Pediu proposta de conteúdo mensal.',
    ownerUserUlid: '',
    ...overrides,
  };
}

async function expectRejects<T extends Error>(
  promise: Promise<unknown>,
  kind: new (...args: never[]) => T,
): Promise<T> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(kind);
  return error as T;
}

/** A cadeia como a trilha a confere (o mesmo payload de `appendCommercialEvent`, C2). */
function chainOf(rows: (typeof commercialEvents.$inferSelect)[]) {
  return rows.map(chainEventOf);
}

async function leadRow(id: number) {
  const [row] = await getDb().select().from(commercialLeads).where(eq(commercialLeads.id, id));
  return row;
}

describe('contatos: cadastro, alcance e situação', () => {
  it('gestor cadastra: vira o responsável, a trilha nasce e a lista mostra o contato', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    const ctx = await contextFor(gestor);
    const { lead, message } = await createLead(ctx, leadInput());
    expect(message).toBe(COMMERCIAL_SCREEN_MESSAGES.leads.created);
    expect(lead.ownerUserId).toBe(gestor.id);
    expect(lead.createdBy).toBe(gestor.id);
    expect(lead.phone).toBe('81999990000');
    const events = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.documentKey, `lead:${lead.ulid}`));
    expect(events.map((event) => event.type)).toEqual([CommercialEventType.LeadCreated]);
    expect(verifyChain(chainOf(events)).ok).toBe(true);
    const list = await listLeads(ctx);
    expect(list.rows.map((row) => row.ulid)).toEqual([lead.ulid]);
    expect(list.rows[0]?.label).toBe('Dr. Paulo Lima · Clínica Sol');
    expect(list.openTotal).toBe(1);
  });

  it('e-mail repetido entre contatos em aberto → 422 com a clínica do existente', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await createLead(ctx, leadInput({ organizationName: 'Clínica Boa Vista' }));
    const error = await expectRejects(
      createLead(ctx, leadInput({ contactName: 'Outra Pessoa', email: 'PAULO@clinicasol.test' })),
      ValidationError,
    );
    expect(error.fieldErrors.email).toEqual([
      COMMERCIAL_MESSAGES.leads.duplicateEmail('Clínica Boa Vista'),
    ]);
  });

  it('responsável precisa fazer orçamentos (criador ou cliente → 422 no campo)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const criador = await createUser({ role: RoleName.Criador });
    const client = await createClient();
    const clientAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const ctx = await contextFor(owner);
    for (const person of [criador, clientAdmin]) {
      const error = await expectRejects(
        createLead(ctx, leadInput({ ownerUserUlid: person.ulid })),
        ValidationError,
      );
      expect(Object.keys(error.fieldErrors)).toEqual(['ownerUserUlid']);
    }
    const gestor = await createUser({ role: RoleName.Gestor });
    const { lead } = await createLead(ctx, leadInput({ ownerUserUlid: gestor.ulid }));
    expect(lead.ownerUserId).toBe(gestor.id);
  });

  it('o gestor só alcança os contatos dele; owner vê todos; criador não vê nenhum', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor });
    const other = await createUser({ role: RoleName.Gestor });
    const criador = await createUser({ role: RoleName.Criador });
    const mine = await createLeadRow({ ownerUserId: gestor.id });
    const theirs = await createLeadRow({ ownerUserId: other.id, createdBy: other.id });
    const gestorCtx = await contextFor(gestor);
    expect((await listLeads(gestorCtx)).rows.map((row) => row.ulid)).toEqual([mine.ulid]);
    await expectRejects(leadDetail(gestorCtx, theirs.ulid), ForbiddenError);
    await expectRejects(
      updateLead(gestorCtx, { ...leadInput(), leadUlid: theirs.ulid, lockVersion: 0 }),
      ForbiddenError,
    );
    expect((await listLeads(await contextFor(owner))).rows).toHaveLength(2);
    await expectRejects(listLeads(await contextFor(criador)), ForbiddenError);
    await expectRejects(leadDetail(gestorCtx, 'nao-e-ulid'), NotFoundError);
  });

  it('editar confere a versão (409); perdido e reaberto mudam a situação e a lista', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { lead } = await createLead(ctx, leadInput());
    const saved = await updateLead(ctx, {
      ...leadInput({ city: 'Olinda/PE' }),
      leadUlid: lead.ulid,
      lockVersion: lead.lockVersion,
    });
    expect(saved.lead.city).toBe('Olinda/PE');
    const stale = await expectRejects(
      updateLead(ctx, { ...leadInput(), leadUlid: lead.ulid, lockVersion: lead.lockVersion }),
      ConflictError,
    );
    expect(stale.message).toBe(COMMERCIAL_MESSAGES.leads.conflict);

    const lost = await markLeadLost(ctx, {
      leadUlid: lead.ulid,
      lockVersion: saved.lead.lockVersion,
      reason: 'Fechou com outra agência.',
    });
    expect(lost.message).toBe(COMMERCIAL_SCREEN_MESSAGES.leads.lost);
    const afterLost = await leadRow(lead.id);
    expect(afterLost?.status).toBe(LeadStatus.Lost);
    expect(afterLost?.lostReason).toBe('Fechou com outra agência.');
    expect((await listLeads(ctx)).rows).toHaveLength(0);
    expect(
      (await listLeads(ctx, { filter: { kind: 'status', status: LeadStatus.Lost } })).rows,
    ).toHaveLength(1);

    await reopenLead(ctx, { leadUlid: lead.ulid, lockVersion: afterLost?.lockVersion ?? 0 });
    expect((await leadRow(lead.id))?.status).toBe(LeadStatus.Open);
    const events = await getDb()
      .select({ type: commercialEvents.type })
      .from(commercialEvents)
      .where(eq(commercialEvents.leadId, lead.id));
    expect(events.map((event) => event.type)).toContain(CommercialEventType.LeadLost);
  });

  it('a busca acha pelo nome, pela clínica, pelo e-mail e pelo telefone', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await createLeadRow({
      contactName: 'Ana Souza',
      organizationName: 'Clínica Mar',
      phone: '5581988887777',
    });
    await createLeadRow({ contactName: 'Bruno', organizationName: 'Estúdio 100%' });
    for (const q of ['ana', 'clínica mar', '8888', '100%']) {
      const rows = (await listLeads(ctx, { q })).rows;
      expect(rows, q).toHaveLength(1);
    }
  });
});

describe('contato vira cliente', () => {
  it('owner cria o cliente pelo caminho do "Cadastrar cliente", leva os orçamentos e dá acesso ao gestor', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor });
    const lead = await createLeadRow({ ownerUserId: gestor.id, createdBy: gestor.id });
    const quote = await createQuote({
      leadId: lead.id,
      ownerUserId: gestor.id,
      numberYear: 2026,
      numberSeq: 113,
      status: QuoteStatus.Accepted,
      acceptedVersion: 1,
    });
    await createQuoteVersion({
      quote,
      columns: {
        contratante: testContratante({ name: 'Clínica Sol Ltda', tradeName: 'Clínica Sol' }),
      },
    });
    const ctx = await contextFor(owner);
    const detail = await leadDetail(ctx, lead.ulid);
    expect(detail.can.convert).toBe(true);
    expect(detail.conversion.name).toBe('Clínica Sol');
    expect(detail.conversion.legalName).toBe('Clínica Sol Ltda');

    const { client, message } = await convertLeadToClient(ctx, {
      leadUlid: lead.ulid,
      mode: 'create',
      name: 'Clínica Sol',
      legalName: 'Clínica Sol Ltda',
      document: '11.222.333/0001-81',
      timezone: 'America/Recife',
      grantAccessToOwner: 'on',
      lockVersion: lead.lockVersion,
    });
    expect(message).toBe(COMMERCIAL_MESSAGES.leads.converted('Clínica Sol', '2026/113'));
    // Normalizado, como no "Cadastrar cliente" (ESPEC-FASE-5, D-D3): a tela formata ao mostrar.
    expect(client.document).toBe(TEST_CNPJ);
    expect(client.createdBy).toBe(owner.id);
    const [moved] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(moved?.clientId).toBe(client.id);
    const converted = await leadRow(lead.id);
    expect(converted?.status).toBe(LeadStatus.Converted);
    expect(converted?.convertedClientId).toBe(client.id);
    expect(converted?.convertedAt).not.toBeNull();
    const links = await getDb()
      .select()
      .from(clientUser)
      .where(and(eq(clientUser.clientId, client.id), eq(clientUser.userId, gestor.id)));
    expect(links).toHaveLength(1);
    // Auditoria do cliente criado (como o "Cadastrar cliente") e do contato com o cliente.
    const clientAudit = await getDb()
      .select()
      .from(activityLog)
      .where(
        and(eq(activityLog.subjectType, MorphType.Client), eq(activityLog.subjectId, client.id)),
      );
    expect(clientAudit.map((entry) => entry.event)).toContain('created');
    const events = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.documentKey, `lead:${lead.ulid}`));
    expect(events.map((event) => event.type)).toContain(CommercialEventType.LeadConverted);

    // De novo: 409 com o nome do cliente; a página mostra o cliente.
    const again = await expectRejects(
      convertLeadToClient(ctx, {
        leadUlid: lead.ulid,
        mode: 'create',
        name: 'Clínica Sol',
        document: TEST_CNPJ,
        timezone: 'America/Recife',
        lockVersion: converted?.lockVersion ?? 0,
      }),
      ConflictError,
    );
    expect(again.message).toBe(COMMERCIAL_MESSAGES.leads.alreadyConverted('Clínica Sol'));
    const afterDetail = await leadDetail(ctx, lead.ulid);
    expect(afterDetail.convertedClient?.ulid).toBe(client.ulid);
    expect(afterDetail.can.convert).toBe(false);
    expect(afterDetail.can.erase).toBe(false);
  });

  it('documento de cliente cadastrado já normalizado → 409 mesmo digitado com pontuação (ESPEC-FASE-5, D-D3)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await createClientAction(ctx, {
      name: 'Clínica Mar',
      timezone: 'America/Recife',
      status: 'active',
      document: '11.222.333/0001-81',
    });
    const lead = await createLeadRow();
    const conflict = await expectRejects(
      convertLeadToClient(ctx, {
        leadUlid: lead.ulid,
        mode: 'create',
        name: 'Outro nome',
        document: ' 11.222.333/0001-81 ',
        timezone: 'America/Recife',
        lockVersion: 0,
      }),
      ConflictError,
    );
    expect(conflict.message).toBe(COMMERCIAL_MESSAGES.leads.documentInOtherClient('Clínica Mar'));
    expect(await getDb().select().from(clients)).toHaveLength(1);
  });

  it('documento que já é de outro cliente → 409; vincular ao existente leva os orçamentos', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const existing = await createClient({
      name: 'Clínica Boa Vista',
      document: '11.222.333/0001-81',
    });
    const lead = await createLeadRow();
    const quote = await createQuote({ leadId: lead.id });
    const ctx = await contextFor(owner);
    const conflict = await expectRejects(
      convertLeadToClient(ctx, {
        leadUlid: lead.ulid,
        mode: 'create',
        name: 'Outro nome',
        document: TEST_CNPJ,
        timezone: 'America/Recife',
        lockVersion: 0,
      }),
      ConflictError,
    );
    expect(conflict.message).toBe(
      COMMERCIAL_MESSAGES.leads.documentInOtherClient('Clínica Boa Vista'),
    );
    // "Criar cliente" sem nome nem documento: os dois campos voltam com o erro.
    const missing = await expectRejects(
      convertLeadToClient(ctx, {
        leadUlid: lead.ulid,
        mode: 'create',
        name: '',
        document: '',
        timezone: 'America/Recife',
        lockVersion: 0,
      }),
      ValidationError,
    );
    expect(Object.keys(missing.fieldErrors).sort()).toEqual(['document', 'name']);
    // "Vincular" não pede nome nem documento do cliente novo (os campos ficam desabilitados).
    const linked = await convertLeadToClient(ctx, {
      leadUlid: lead.ulid,
      mode: 'link',
      clientUlid: existing.ulid,
      timezone: 'America/Recife',
      lockVersion: 0,
    });
    expect(linked.client.id).toBe(existing.id);
    expect(linked.message).toBe(COMMERCIAL_SCREEN_MESSAGES.leads.linked('Clínica Boa Vista'));
    const [moved] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(moved?.clientId).toBe(existing.id);
    expect(await getDb().select().from(clients)).toHaveLength(1);
  });

  it('vincular a cliente arquivado → 404; versão velha → 409; fuso desconhecido → 422', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const archived = await createClient({ deletedAt: new Date() });
    const lead = await createLeadRow();
    const ctx = await contextFor(owner);
    const base = {
      leadUlid: lead.ulid,
      name: 'Clínica Sol',
      document: TEST_CNPJ,
      timezone: 'America/Recife',
      lockVersion: 0,
    };
    await expectRejects(
      convertLeadToClient(ctx, { ...base, mode: 'link', clientUlid: archived.ulid }),
      NotFoundError,
    );
    await expectRejects(
      convertLeadToClient(ctx, { ...base, mode: 'create', lockVersion: 7 }),
      ConflictError,
    );
    const zone = await expectRejects(
      convertLeadToClient(ctx, { ...base, mode: 'create', timezone: 'Lua/Base' }),
      ValidationError,
    );
    expect(Object.keys(zone.fieldErrors)).toEqual(['timezone']);
    expect((await leadRow(lead.id))?.status).toBe(LeadStatus.Open);
    expect(await getDb().select().from(clients)).toHaveLength(1);
  });

  it('gestor não converte (403) e pede aos donos: só owners e admins ativos recebem o aviso', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    const owner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });
    await createUser({ role: RoleName.Admin, isActive: false });
    const lead = await createLeadRow({ ownerUserId: gestor.id });
    const ctx = await contextFor(gestor);
    const detail = await leadDetail(ctx, lead.ulid);
    expect(detail.can.convert).toBe(false);
    expect(detail.can.requestConversion).toBe(true);
    expect(detail.can.erase).toBe(false);
    await expectRejects(
      convertLeadToClient(ctx, {
        leadUlid: lead.ulid,
        mode: 'create',
        name: 'Clínica Sol',
        document: TEST_CNPJ,
        timezone: 'America/Recife',
        lockVersion: 0,
      }),
      ForbiddenError,
    );
    const result = await requestLeadConversion(ctx, lead.ulid);
    expect(result.message).toBe(COMMERCIAL_SCREEN_MESSAGES.leads.requestSent);
    const sent = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.type, NotificationType.LeadConversionNeeded));
    expect(sent.map((row) => row.notifiableId).sort()).toEqual([owner.id, admin.id].sort());
    expect(sent[0]?.data).toMatchObject({ lead_ulid: lead.ulid });
    expect(await getDb().select().from(clients)).toHaveLength(0);
  });

  it('o "Cadastrar cliente" continua igual depois da extração do insertClientRow', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const client = await createClientAction(ctx, {
      name: 'Cliente Direto',
      legalName: '',
      document: '',
      timezone: 'America/Sao_Paulo',
      contractStart: '',
      status: 'active',
      notes: '',
    });
    expect(client.name).toBe('Cliente Direto');
    const audit = await getDb()
      .select()
      .from(activityLog)
      .where(
        and(eq(activityLog.subjectType, MorphType.Client), eq(activityLog.subjectId, client.id)),
      );
    expect(audit.map((entry) => entry.event)).toEqual(['created']);
  });
});

describe('excluir contato', () => {
  it('apaga contato, orçamentos, auditoria, notificações, arquivos e e-mails na fila pelo ULID', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { lead } = await createLead(ctx, leadInput());
    const quote = await createQuote({ leadId: lead.id });
    await createQuoteVersion({ quote });
    const kept = await createLeadRow();
    await getDb()
      .insert(notifications)
      .values({
        type: NotificationType.LeadConversionNeeded,
        notifiableType: MorphType.User,
        notifiableId: owner.id,
        data: { lead_ulid: lead.ulid, lead_name: 'Clínica Sol' },
      });
    const storage = getStorage();
    const folder = leadStorageFolder(lead.ulid);
    await storage.write(`${folder}/orcamentos/v1.pdf`, Buffer.from('%PDF-1.7'));
    await storage.write(`agencia/contatos/${kept.ulid}/a.pdf`, Buffer.from('%PDF-1.7'));
    const mail = getQueue(QueueName.Mail);
    const aboutErased = await mail.add(
      JobName.SendMail,
      {
        template: 'quote-sent',
        to: ['ana@clinicasol.test'],
        data: { url: `https://x.test/q/${quote.ulid}` },
      },
      { delay: 60_000 },
    );
    const aboutKept = await mail.add(
      JobName.SendMail,
      { template: 'quote-sent', to: ['b@x.test'], data: { url: `https://x.test/l/${kept.ulid}` } },
      { delay: 60_000 },
    );

    const wrong = await expectRejects(
      eraseLead(ctx, { leadUlid: lead.ulid, confirmName: 'Outro nome' }),
      ValidationError,
    );
    expect(wrong.fieldErrors.confirmName).toEqual([
      COMMERCIAL_SCREEN_MESSAGES.leads.eraseNameMismatch,
    ]);

    const result = await eraseLead(ctx, {
      leadUlid: lead.ulid,
      confirmName: '  dr. paulo   LIMA ',
    });
    expect(result.quotesRemoved).toBe(1);
    expect(result.message).toBe(COMMERCIAL_SCREEN_MESSAGES.leads.erased('Dr. Paulo Lima'));
    expect(await leadRow(lead.id)).toBeUndefined();
    expect(await getDb().select().from(quotes).where(eq(quotes.id, quote.id))).toHaveLength(0);
    expect(
      await getDb().select().from(quoteVersions).where(eq(quoteVersions.quoteId, quote.id)),
    ).toHaveLength(0);
    expect(
      await getDb()
        .select()
        .from(commercialEvents)
        .where(eq(commercialEvents.documentKey, `lead:${lead.ulid}`)),
    ).toHaveLength(0);
    expect(
      await getDb()
        .select()
        .from(notifications)
        .where(sql`${notifications.data} ->> 'lead_ulid' = ${lead.ulid}`),
    ).toHaveLength(0);
    const leftovers = await getDb()
      .select()
      .from(activityLog)
      .where(
        and(
          eq(activityLog.subjectType, MorphType.CommercialLead),
          eq(activityLog.subjectId, lead.id),
        ),
      );
    expect(leftovers).toHaveLength(0);
    const [erase] = await getDb().select().from(activityLog).where(eq(activityLog.event, 'erase'));
    expect(erase?.properties).toMatchObject({ lead_ulid: lead.ulid, orcamentos_removidos: 1 });
    expect(JSON.stringify(erase?.properties)).not.toContain('paulo@clinicasol.test');
    expect(await storage.stat(`${folder}/orcamentos/v1.pdf`)).toBeNull();
    expect(await storage.stat(`agencia/contatos/${kept.ulid}/a.pdf`)).not.toBeNull();
    expect(await mail.getJob(String(aboutErased.id))).toBeUndefined();
    expect(await mail.getJob(String(aboutKept.id))).toBeDefined();
    expect(await leadRow(kept.id)).toBeDefined();
  });

  it('convertido → 409 com o caminho da LGPD; gestor → 403; ULID torto → 404', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor });
    const client = await createClient();
    const converted = await createLeadRow({
      status: LeadStatus.Converted,
      convertedClientId: client.id,
      convertedAt: new Date(),
    });
    const mine = await createLeadRow({ ownerUserId: gestor.id });
    const conflict = await expectRejects(
      eraseLead(await contextFor(owner), {
        leadUlid: converted.ulid,
        confirmName: converted.contactName,
      }),
      ConflictError,
    );
    expect(conflict.message).toBe(COMMERCIAL_MESSAGES.leads.eraseConverted);
    await expectRejects(
      eraseLead(await contextFor(gestor), { leadUlid: mine.ulid, confirmName: mine.contactName }),
      ForbiddenError,
    );
    await expectRejects(
      eraseLead(await contextFor(owner), { leadUlid: 'nao-e-ulid', confirmName: 'x' }),
      NotFoundError,
    );
    expect(await leadRow(mine.id)).toBeDefined();
  });
});
