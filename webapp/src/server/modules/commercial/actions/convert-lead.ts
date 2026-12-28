import 'server-only';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { clientPolicy, commercialLeadPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { RoleName } from '@/server/authz/roles';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import { clients, clientUser, commercialLeads, MorphType, quotes, users } from '@/server/db/schema';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { insertClientRow } from '@/server/modules/clients/actions/create-client';
import { type ClientRow, findClientByUlid } from '@/server/modules/clients/queries';
import { CLIENT_MESSAGES } from '@/server/modules/clients/rules';
import { ClientStatus, CommercialEventType, LeadStatus } from '@/shared/enums';
import { normalizeBrDocument } from '@/shared/rules/br-document';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { formatDocumentNumber } from '@/shared/rules/document-number';
import { isKnownTimeZone } from '@/shared/rules/timezones';
import { convertLeadSchema } from '@/shared/schemas/commercial';
import { billingReleaseActor, onQuoteBillingReleased } from '../billing-release';
import { appendCommercialEvent, leadDocumentKey, userActor } from '../events';
import { convertedLeadConflict, findLeadByUlid, leadRecord } from '../lead-records';

/**
 * Contato vira cliente (ESPEC-FASES-2-4, G.2.3 e G.5.2, `convertLeadToClient`; decisão C-D4: só
 * owner ou admin, com os dados pré-preenchidos).
 *
 * - Autoriza `commercialLeadPolicy.convert` (`clients.create`). Contato que já virou cliente →
 *   409 "Este contato já virou cliente (Clínica Sol)." (antes da policy, que nega o convertido).
 * - `mode: 'create'`: cria o cliente pelo mesmo caminho do "Cadastrar cliente"
 *   (`insertClientRow`, com a auditoria `created` do Client; o documento vai normalizado, como no
 *   cadastro, ESPEC-FASE-5, D-D3); documento que já é de outro cliente
 *   → 409 "Já existe o cliente Clínica Boa Vista com este CNPJ. Vincule o orçamento a ele ou crie
 *   um cliente novo." (a tela oferece "Vincular").
 * - `mode: 'link'`: leva o contato para um cliente que já existe e que a pessoa alcança
 *   (`clientPolicy.view`); cliente arquivado → 404, como em todo o webapp.
 * - Ordem das travas (G.5.2): contato `FOR UPDATE` → orçamentos dele `FOR UPDATE` (por id) →
 *   cliente novo (ou o existente `FOR KEY SHARE`) → contato `converted` (a linha já travada no
 *   começo) → `quotes.client_id` → `client_user` do responsável (se pedido e se ele é gestor ou
 *   criador: owner e admin já veem todos). O contato vira cliente antes dos orçamentos porque o
 *   banco só deixa o orçamento numerado ganhar cliente quando o contato dele já é desse cliente
 *   (gatilho da migration 0013, VER-03). Na mesma transação: auditoria do contato (com o
 *   `client_id`, que a exclusão LGPD do cliente usa) e o evento `lead.converted`.
 * - Na Fase 4 (F4-8), os orçamentos do contato que já estavam liberados ganham a cobrança aqui
 *   (`onQuoteBillingReleased` → `materializeReleasedQuote`), depois de gravar o cliente.
 */

async function clientWithDocument(document: string): Promise<{ name: string } | undefined> {
  const normalized = normalizeBrDocument(document);
  const [found] = await getDb()
    .select({ name: clients.name })
    .from(clients)
    .where(
      and(
        isNull(clients.deletedAt),
        sql`regexp_replace(upper(coalesce(${clients.document}, '')), '[^0-9A-Z]', '', 'g') = ${normalized}`,
      ),
    )
    .limit(1);
  return found;
}

async function lockActiveClient(tx: DbOrTx, clientId: number): Promise<void> {
  const [client] = await tx
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)))
    .for('key share')
    .limit(1);
  if (client === undefined) {
    throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
  }
}

/** Número do orçamento aceito (ou do mais recente com número), para a mensagem de sucesso. */
async function quoteNumberOf(tx: DbOrTx, leadId: number): Promise<string | null> {
  const [numbered] = await tx
    .select({ year: quotes.numberYear, seq: quotes.numberSeq })
    .from(quotes)
    .where(and(eq(quotes.leadId, leadId), sql`${quotes.numberSeq} is not null`))
    .orderBy(sql`${quotes.acceptedAt} desc nulls last`, desc(quotes.id))
    .limit(1);
  return numbered?.year != null && numbered.seq != null
    ? formatDocumentNumber('quote', numbered.year, numbered.seq)
    : null;
}

export async function convertLeadToClient(
  ctx: RequestContext,
  input: unknown,
): Promise<{ client: ClientRow; message: string }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(convertLeadSchema, input);
  if (!isKnownTimeZone(data.timezone)) {
    throw ValidationError.field('timezone', 'Fuso horário desconhecido. Escolha um fuso da lista.');
  }
  const found = await findLeadByUlid(data.leadUlid);
  assertCan(ctx, commercialLeadPolicy, 'view', leadRecord(found));
  if (found.status === LeadStatus.Converted) {
    throw await convertedLeadConflict(getDb(), found);
  }
  assertCan(ctx, commercialLeadPolicy, 'convert', leadRecord(found));
  assertCan(ctx, clientPolicy, 'create');

  let target: ClientRow | null = null;
  if (data.mode === 'link') {
    target = await findClientByUlid(data.clientUlid ?? '');
    assertCan(ctx, clientPolicy, 'view', target);
  } else {
    const existing = await clientWithDocument(data.document ?? '');
    if (existing !== undefined) {
      throw new ConflictError(COMMERCIAL_MESSAGES.leads.documentInOtherClient(existing.name), {
        code: 'document_in_other_client',
      });
    }
  }

  const result = await withTransaction(async (tx) => {
    const lead = await findLeadByUlid(data.leadUlid, tx, { forUpdate: true });
    if (lead.status === LeadStatus.Converted) {
      throw await convertedLeadConflict(tx, lead);
    }
    if (lead.lockVersion !== data.lockVersion) {
      throw new ConflictError(COMMERCIAL_MESSAGES.leads.conflict);
    }
    const leadQuotes = await tx
      .select({ id: quotes.id, billingReleasedAt: quotes.billingReleasedAt })
      .from(quotes)
      .where(eq(quotes.leadId, lead.id))
      .orderBy(asc(quotes.id))
      .for('update');

    let client: ClientRow;
    if (target === null) {
      client = await insertClientRow(
        tx,
        {
          // Em "Criar cliente" o Zod garante nome e documento (já conferido e normalizado: o
          // cliente guarda o CNPJ ou CPF normalizado, como o cadastro, ESPEC-FASE-5, D-D3).
          name: data.name ?? '',
          legalName: data.legalName,
          document: data.document,
          timezone: data.timezone,
          contractStart: null,
          status: ClientStatus.Active,
          notes: null,
          primaryColor: null,
        },
        actor.id,
        ctx,
      );
    } else {
      await lockActiveClient(tx, target.id);
      client = target;
    }

    // O contato vira este cliente antes de os orçamentos irem para ele: o gatilho do documento
    // numerado (migration 0013, VER-03) só deixa o orçamento emitido ganhar cliente quando o
    // contato dele já aponta para esse cliente (`converted_client_id`).
    const [after] = await tx
      .update(commercialLeads)
      .set({
        status: LeadStatus.Converted,
        convertedClientId: client.id,
        convertedAt: sql`now()`,
      })
      .where(eq(commercialLeads.id, lead.id))
      .returning();
    if (leadQuotes.length > 0) {
      await tx.update(quotes).set({ clientId: client.id }).where(eq(quotes.leadId, lead.id));
    }
    // F4-8: o orçamento do contato aceito (sem contrato) já estava liberado, mas sem cliente não
    // havia a quem cobrar. Com o cliente gravado, a cobrança nasce aqui, na mesma transação e
    // depois das travas dos orçamentos (já seguros acima, em ordem de id).
    const release = billingReleaseActor(ctx);
    for (const released of leadQuotes.filter((row) => row.billingReleasedAt !== null)) {
      await onQuoteBillingReleased(tx, released.id, release);
    }

    if (data.grantAccessToOwner && lead.ownerUserId !== null) {
      await grantAccess(ctx, tx, client, lead.ownerUserId);
    }

    await auditWebappChange(tx, {
      model: 'CommercialLead',
      event: 'updated',
      subjectId: lead.id,
      clientId: client.id,
      before: lead,
      after: after ?? null,
      causer: ctx,
    });
    await appendCommercialEvent(tx, {
      documentKey: leadDocumentKey(lead.ulid),
      type: CommercialEventType.LeadConverted,
      actor: userActor(ctx),
      data: { lead: lead.ulid, client: client.ulid, quotes: leadQuotes.length },
      refs: { leadId: lead.id },
    });
    return { client, number: await quoteNumberOf(tx, lead.id) };
  });

  const message =
    target !== null
      ? COMMERCIAL_SCREEN_MESSAGES.leads.linked(result.client.name)
      : result.number !== null
        ? COMMERCIAL_MESSAGES.leads.converted(result.client.name, result.number)
        : COMMERCIAL_SCREEN_MESSAGES.leads.converted(result.client.name);
  return { client: result.client, message };
}

/**
 * "Dar acesso ao cliente para {responsável}": o vínculo `client_user` (como o "Dar acesso" da
 * página do cliente, com a auditoria `member_added`) só para gestor ou criador ativo; owner e
 * admin já enxergam todos os clientes, e o vínculo repetido não muda nada.
 */
async function grantAccess(
  ctx: RequestContext,
  tx: DbOrTx,
  client: ClientRow,
  userId: number,
): Promise<void> {
  const [person] = await tx
    .select({ id: users.id, type: users.type, role: users.role, isActive: users.isActive })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);
  if (
    person === undefined ||
    person.type !== 'agency' ||
    !person.isActive ||
    (person.role !== RoleName.Gestor && person.role !== RoleName.Criador)
  ) {
    return;
  }
  // Área `comercial` de `clients.manage_team` (ESPEC-FASE-5, A.3): quem converte pelo Comercial não
  // precisa do módulo Clientes para dar acesso ao responsável pelo contato.
  assertCan(ctx, clientPolicy, 'linkLeadOwner', client);
  const inserted = await tx
    .insert(clientUser)
    .values({ clientId: client.id, userId: person.id, role: person.role })
    .onConflictDoNothing({ target: [clientUser.clientId, clientUser.userId] })
    .returning({ id: clientUser.id });
  if (inserted.length === 0) {
    return;
  }
  await recordActivity(
    {
      logName: 'Client',
      description: 'Acesso ao cliente concedido',
      event: 'member_added',
      subject: { type: MorphType.Client, id: client.id },
      causerId: ctx.user?.id ?? null,
      properties: { user_id: person.id, role: person.role },
    },
    tx,
  );
}
