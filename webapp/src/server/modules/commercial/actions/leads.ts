import 'server-only';
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { moduleGrantedSql } from '@/server/authz/modules';
import { WebappPermission } from '@/server/authz/permissions';
import { commercialLeadPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { RoleName } from '@/server/authz/roles';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import { commercialLeads, NotificationType, users } from '@/server/db/schema';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { insertNotification } from '@/server/modules/notifications/records';
import { AppModule, CommercialEventType, LeadStatus } from '@/shared/enums';
import { brDocumentKindOf } from '@/shared/rules/br-document';
import { leadDisplayName } from '@/shared/rules/commercial/leads';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { effectiveModules } from '@/shared/rules/modules';
import {
  type LeadCreateData,
  leadCreateSchema,
  leadLostSchema,
  leadReopenSchema,
  leadUpdateSchema,
} from '@/shared/schemas/commercial';
import { appendCommercialEvent, leadDocumentKey, userActor } from '../events';
import { convertedLeadConflict, findLeadByUlid, type LeadRow, leadRecord } from '../lead-records';

/**
 * Contatos em negociação (ESPEC-FASES-2-4, G.2.2, item 1, e G.5.2): cadastrar, editar, marcar como
 * perdido, voltar para em negociação e, para o gestor, pedir a um proprietário que cadastre o
 * cliente (G.2.3). Autoriza `commercialLeadPolicy` (`commercial.manage`; quem não vê todos os
 * clientes alcança o contato de que é responsável ou que cadastrou). Cada mudança trava o contato
 * (`FOR UPDATE`) e confere a versão lida (`lockVersion`, 409); audita (`CommercialLead`, sem
 * cliente) e grava a trilha `lead.created`/`lead.lost` na cadeia do contato.
 *
 * - Responsável: quem a pessoa escolher entre quem faz orçamentos (owner, admin e gestor ativos,
 *   com o módulo Comercial — ESPEC-FASE-5, P-D14); sem escolha, quem cadastrou (assim o gestor
 *   continua vendo o contato).
 * - E-mail repetido entre os contatos que não viraram cliente → 422 no campo com a clínica do
 *   existente ("Já existe um contato com este e-mail (Clínica Boa Vista)…").
 */

const OWNER_FIELD = 'ownerUserUlid';
const OWNER_MESSAGE =
  'Escolha como responsável alguém da equipe que faz orçamentos (proprietário, administrador ou gestor ativo, com acesso ao Comercial).';

async function resolveOwner(db: DbOrTx, ulid: string | null, fallback: number): Promise<number> {
  if (ulid === null) {
    return fallback;
  }
  if (!isUlid(ulid)) {
    throw ValidationError.field(OWNER_FIELD, OWNER_MESSAGE);
  }
  const [person] = await db
    .select({
      id: users.id,
      type: users.type,
      role: users.role,
      modules: users.modules,
      isActive: users.isActive,
    })
    .from(users)
    .where(and(eq(users.ulid, ulid), isNull(users.deletedAt)))
    .limit(1);
  if (
    person === undefined ||
    person.type !== 'agency' ||
    !person.isActive ||
    person.role === null ||
    !WebappPermission.roleHas(person.role, WebappPermission.CommercialManage) ||
    !effectiveModules(person).includes(AppModule.Comercial)
  ) {
    throw ValidationError.field(OWNER_FIELD, OWNER_MESSAGE);
  }
  return person.id;
}

async function assertEmailFree(db: DbOrTx, email: string | null, exceptId?: number) {
  if (email === null) {
    return;
  }
  const [taken] = await db
    .select({
      contactName: commercialLeads.contactName,
      organizationName: commercialLeads.organizationName,
    })
    .from(commercialLeads)
    .where(
      and(
        sql`lower(${commercialLeads.email}) = ${email.toLowerCase()}`,
        ne(commercialLeads.status, LeadStatus.Converted),
        exceptId === undefined ? undefined : ne(commercialLeads.id, exceptId),
      ),
    )
    .limit(1);
  if (taken !== undefined) {
    throw ValidationError.field(
      'email',
      COMMERCIAL_MESSAGES.leads.duplicateEmail(leadDisplayName(taken)),
    );
  }
}

function leadColumns(data: LeadCreateData) {
  return {
    contactName: data.contactName,
    organizationName: data.organizationName,
    document: data.document,
    documentKind: data.document === null ? null : brDocumentKindOf(data.document),
    email: data.email,
    phone: data.phone,
    city: data.city,
    source: data.source,
    notes: data.notes,
  };
}

function assertSameVersion(lead: LeadRow, expected: number): void {
  if (lead.lockVersion !== expected) {
    throw new ConflictError(COMMERCIAL_MESSAGES.leads.conflict);
  }
}

/** "Novo contato" → "Salvar contato". */
export async function createLead(
  ctx: RequestContext,
  input: unknown,
): Promise<{ lead: LeadRow; message: string }> {
  assertCan(ctx, commercialLeadPolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(leadCreateSchema, input);
  const lead = await withTransaction(async (tx) => {
    const ownerUserId = await resolveOwner(tx, data.ownerUserUlid, actor.id);
    await assertEmailFree(tx, data.email);
    const [created] = await tx
      .insert(commercialLeads)
      .values({
        ...leadColumns(data),
        status: LeadStatus.Open,
        ownerUserId,
        createdBy: actor.id,
      })
      .returning();
    if (created === undefined) {
      throw new Error('Não foi possível gravar o contato.');
    }
    await auditWebappChange(tx, {
      model: 'CommercialLead',
      event: 'created',
      subjectId: created.id,
      clientId: null,
      after: created,
      causer: ctx,
    });
    await appendCommercialEvent(tx, {
      documentKey: leadDocumentKey(created.ulid),
      type: CommercialEventType.LeadCreated,
      actor: userActor(ctx),
      data: { lead: created.ulid },
      refs: { leadId: created.id },
    });
    return created;
  });
  return { lead, message: COMMERCIAL_SCREEN_MESSAGES.leads.created };
}

/** Carrega, autoriza `update` e trava o contato na transação. */
async function lockForUpdate(
  ctx: RequestContext,
  tx: DbOrTx,
  leadUlid: string,
  lockVersion: number,
): Promise<LeadRow> {
  const lead = await findLeadByUlid(leadUlid, tx, { forUpdate: true });
  assertCan(ctx, commercialLeadPolicy, 'view', leadRecord(lead));
  if (lead.status === LeadStatus.Converted) {
    throw await convertedLeadConflict(tx, lead);
  }
  assertCan(ctx, commercialLeadPolicy, 'update', leadRecord(lead));
  assertSameVersion(lead, lockVersion);
  return lead;
}

/** Edição do contato (não convertido). */
export async function updateLead(
  ctx: RequestContext,
  input: unknown,
): Promise<{ lead: LeadRow; message: string }> {
  const data = parseInput(leadUpdateSchema, input);
  const found = await findLeadByUlid(data.leadUlid);
  assertCan(ctx, commercialLeadPolicy, 'view', leadRecord(found));
  const lead = await withTransaction(async (tx) => {
    const before = await lockForUpdate(ctx, tx, data.leadUlid, data.lockVersion);
    const ownerUserId =
      data.ownerUserUlid === null
        ? before.ownerUserId
        : await resolveOwner(tx, data.ownerUserUlid, before.ownerUserId ?? 0);
    await assertEmailFree(tx, data.email, before.id);
    const [after] = await tx
      .update(commercialLeads)
      .set({ ...leadColumns(data), ownerUserId })
      .where(eq(commercialLeads.id, before.id))
      .returning();
    if (after === undefined) {
      throw new Error('Não foi possível gravar o contato.');
    }
    await auditWebappChange(tx, {
      model: 'CommercialLead',
      event: 'updated',
      subjectId: after.id,
      clientId: null,
      before,
      after,
      causer: ctx,
    });
    return after;
  });
  return { lead, message: COMMERCIAL_SCREEN_MESSAGES.leads.saved };
}

/** "Marcar como perdido" (com o motivo opcional). */
export async function markLeadLost(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const data = parseInput(leadLostSchema, input);
  const found = await findLeadByUlid(data.leadUlid);
  assertCan(ctx, commercialLeadPolicy, 'view', leadRecord(found));
  await withTransaction(async (tx) => {
    const before = await lockForUpdate(ctx, tx, data.leadUlid, data.lockVersion);
    LeadStatus.assertCanTransitionTo(before.status, LeadStatus.Lost);
    const [after] = await tx
      .update(commercialLeads)
      .set({ status: LeadStatus.Lost, lostReason: data.reason })
      .where(eq(commercialLeads.id, before.id))
      .returning();
    await auditWebappChange(tx, {
      model: 'CommercialLead',
      event: 'updated',
      subjectId: before.id,
      clientId: null,
      before,
      after: after ?? null,
      causer: ctx,
    });
    await appendCommercialEvent(tx, {
      documentKey: leadDocumentKey(before.ulid),
      type: CommercialEventType.LeadLost,
      actor: userActor(ctx),
      data: { lead: before.ulid },
      refs: { leadId: before.id },
    });
  });
  return { message: COMMERCIAL_SCREEN_MESSAGES.leads.lost };
}

/** "Voltar para em negociação" (perdido → em negociação). */
export async function reopenLead(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const data = parseInput(leadReopenSchema, input);
  const found = await findLeadByUlid(data.leadUlid);
  assertCan(ctx, commercialLeadPolicy, 'view', leadRecord(found));
  await withTransaction(async (tx) => {
    const before = await lockForUpdate(ctx, tx, data.leadUlid, data.lockVersion);
    LeadStatus.assertCanTransitionTo(before.status, LeadStatus.Open);
    const [after] = await tx
      .update(commercialLeads)
      .set({ status: LeadStatus.Open, lostReason: null })
      .where(eq(commercialLeads.id, before.id))
      .returning();
    await auditWebappChange(tx, {
      model: 'CommercialLead',
      event: 'updated',
      subjectId: before.id,
      clientId: null,
      before,
      after: after ?? null,
      causer: ctx,
    });
  });
  return { message: COMMERCIAL_SCREEN_MESSAGES.leads.reopened };
}

/**
 * O gestor (sem `clients.create`) pede a um proprietário ou administrador que cadastre o cliente
 * (G.2.3): uma notificação `LeadConversionNeeded` para cada owner e admin ativo com o módulo
 * Comercial (ESPEC-FASE-5, P-D14; o proprietário nunca é cortado), com o ULID do contato
 * (`lead_ulid`, que a exclusão do contato apaga) e quem pediu.
 */
export async function requestLeadConversion(
  ctx: RequestContext,
  leadUlid: string,
): Promise<{ message: string }> {
  const actor = requireContextUser(ctx);
  const found = await findLeadByUlid(leadUlid);
  assertCan(ctx, commercialLeadPolicy, 'view', leadRecord(found));
  if (found.status === LeadStatus.Converted) {
    throw await convertedLeadConflict(getDb(), found);
  }
  await withTransaction(async (tx) => {
    const managers = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.type, 'agency'),
          eq(users.isActive, true),
          isNull(users.deletedAt),
          inArray(users.role, [RoleName.Owner, RoleName.Admin]),
          moduleGrantedSql(users.modules, AppModule.Comercial),
        ),
      );
    for (const manager of managers) {
      await insertNotification(tx, NotificationType.LeadConversionNeeded, manager.id, {
        lead_ulid: found.ulid,
        lead_name: leadDisplayName(found),
        requested_by: actor.id,
      });
    }
  });
  return { message: COMMERCIAL_SCREEN_MESSAGES.leads.requestSent };
}
