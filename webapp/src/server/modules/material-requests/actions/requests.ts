import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { clientPolicy, materialRequestPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type Transaction, withTransaction } from '@/server/db/client';
import { contentIdeas, materialRequestItems, materialRequests } from '@/server/db/schema';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone, findClientForForm } from '@/server/modules/clients/queries';
import { ensureRootFolderInTx, insertFolderInTx } from '@/server/modules/media/actions/folders';
import { MaterialRequestStatus } from '@/shared/enums';
import { localDateIn } from '@/shared/rules/agency-time';
import { MATERIAL_MESSAGES, MATERIAL_ROOT_FOLDER } from '@/shared/rules/material-requests';
import { MEDIA_FOLDER_NAME_MAX } from '@/shared/rules/media';
import {
  materialRequestFormSchema,
  materialRequestRefSchema,
} from '@/shared/schemas/material-requests';
import { recordRequestedNotifications, sendRequestedNotices } from '../notify';
import { clientSendersOf } from '../recipients';
import {
  findMaterialRequestByUlid,
  itemsOfRequest,
  lockMaterialRequest,
  type MaterialRequestRow,
} from '../records';

/**
 * Pedidos de material — rascunho, envio, cancelamento e conclusão (ESPEC-FASE-5, A-D19 a A-D23;
 * FA.4; trilha A2). Forma de sempre: `(ctx, input)` → Zod → policy → transação → auditoria
 * (`MaterialRequest`: título, situação e prazo). Pedido por ULID sem escopo: de outro cliente → 403
 * pela policy; malformado ou inexistente → 404.
 */

function assertClientActive(active: boolean): void {
  if (!active) {
    throw new NotFoundError(MATERIAL_MESSAGES.clientArchived);
  }
}

/** Prazo no passado (no fuso do cliente) é recusado; hoje vale. */
function assertDueNotPast(
  dueOn: string | null,
  timeZone: string,
  now: Date,
  as: 'field' | 'general' = 'field',
): void {
  if (dueOn !== null && dueOn < localDateIn(now, timeZone)) {
    throw as === 'field'
      ? ValidationError.field('dueOn', MATERIAL_MESSAGES.dueOnPast)
      : new ValidationError({}, MATERIAL_MESSAGES.dueOnPastOnSend);
  }
}

/**
 * Tema da pauta do mesmo cliente (A-D26; revisão adversarial: referência de outro cliente → 422
 * "Escolha um item deste cliente." e nada gravado, no padrão de `resolveCampaign`).
 */
async function resolveContentIdea(
  tx: Transaction,
  ulid: string | null,
  clientId: number,
): Promise<number | null> {
  if (ulid === null) {
    return null;
  }
  if (!isUlid(ulid)) {
    throw ValidationError.field('contentIdeaUlid', MATERIAL_MESSAGES.otherClientReference);
  }
  const [idea] = await tx
    .select({ id: contentIdeas.id })
    .from(contentIdeas)
    .where(
      and(
        eq(contentIdeas.ulid, ulid),
        eq(contentIdeas.clientId, clientId),
        isNull(contentIdeas.deletedAt),
      ),
    )
    .limit(1);
  if (idea === undefined) {
    throw ValidationError.field('contentIdeaUlid', MATERIAL_MESSAGES.otherClientReference);
  }
  return idea.id;
}

export interface SavedMaterialRequest {
  request: MaterialRequestRow;
  clientUlid: string;
  created: boolean;
  message: string;
}

/**
 * "Salvar rascunho" (novo ou edição de um rascunho): título, recado, prazo opcional e o checklist
 * (1 a 30 itens). Criar exige `briefs.manage` (agência) e alcançar o cliente; editar, `update` no
 * pedido, e só enquanto rascunho (409). Na edição os itens são trocados de uma vez (rascunho não
 * tem arquivo nem resposta).
 */
export async function saveMaterialRequest(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<SavedMaterialRequest> {
  const actor = requireContextUser(ctx);
  const data = parseInput(materialRequestFormSchema, input);
  const existing =
    data.requestUlid === null || data.requestUlid === undefined || data.requestUlid === ''
      ? null
      : await findMaterialRequestByUlid(data.requestUlid);
  if (existing === null) {
    assertCan(ctx, materialRequestPolicy, 'create');
  } else {
    assertCan(ctx, materialRequestPolicy, 'update', existing.request);
    assertClientActive(existing.client.active);
    if (existing.client.ulid !== data.clientUlid) {
      throw ValidationError.field('clientUlid', MATERIAL_MESSAGES.client);
    }
  }

  return withTransaction(async (tx) => {
    let client: { id: number; ulid: string; timezone: string | null };
    if (existing === null) {
      const found = await findClientForForm(
        data.clientUlid,
        'clientUlid',
        MATERIAL_MESSAGES.client,
        tx,
      );
      assertCan(ctx, clientPolicy, 'view', found);
      client = found;
    } else {
      client = existing.client;
    }
    assertDueNotPast(data.dueOn, displayTimezone(client.timezone), now);
    const contentIdeaId = await resolveContentIdea(tx, data.contentIdeaUlid, client.id);

    let request: MaterialRequestRow;
    if (existing === null) {
      const [created] = await tx
        .insert(materialRequests)
        .values({
          clientId: client.id,
          title: data.title,
          message: data.message,
          dueOn: data.dueOn,
          contentIdeaId,
          status: MaterialRequestStatus.Draft,
          createdBy: actor.id,
        })
        .returning();
      if (created === undefined) {
        throw new Error('Não foi possível gravar o pedido de material.');
      }
      request = created;
      await auditWebappChange(tx, {
        model: 'MaterialRequest',
        event: 'created',
        subjectId: request.id,
        clientId: request.clientId,
        after: request,
        causer: ctx,
      });
    } else {
      const before = await lockMaterialRequest(tx, existing.request.id);
      if (before.status !== MaterialRequestStatus.Draft) {
        throw new ConflictError(MATERIAL_MESSAGES.notDraft);
      }
      const [updated] = await tx
        .update(materialRequests)
        .set({ title: data.title, message: data.message, dueOn: data.dueOn, contentIdeaId })
        .where(eq(materialRequests.id, before.id))
        .returning();
      if (updated === undefined) {
        throw new NotFoundError(MATERIAL_MESSAGES.requestNotFound);
      }
      request = updated;
      await tx.delete(materialRequestItems).where(eq(materialRequestItems.requestId, request.id));
      await auditWebappChange(tx, {
        model: 'MaterialRequest',
        event: 'updated',
        subjectId: request.id,
        clientId: request.clientId,
        before,
        after: request,
        causer: ctx,
      });
    }

    await tx.insert(materialRequestItems).values(
      data.items.map((item, position) => ({
        clientId: request.clientId,
        requestId: request.id,
        position,
        label: item.label,
        hint: item.hint,
        kind: item.kind,
        required: item.required,
      })),
    );
    return {
      request,
      clientUlid: client.ulid,
      created: existing === null,
      message: MATERIAL_MESSAGES.saved(request.title),
    };
  });
}

/** Nome da pasta do pedido: o título, cortado no limite das pastas sem partir caractere. */
function folderNameFor(title: string): string {
  return Array.from(title).slice(0, MEDIA_FOLDER_NAME_MAX).join('').trim() || 'Pedido';
}

/**
 * Pasta "Pedidos de material/{título}" do pedido, criada se faltar (no envio, ou de novo se a
 * agência apagou a pasta: `folder_id` vira nulo). Na transação de quem chama, depois de travar o
 * pedido (pedido → pastas, A.8).
 */
export async function ensureRequestFolderInTx(
  tx: Transaction,
  request: Pick<MaterialRequestRow, 'id' | 'clientId' | 'title' | 'folderId'>,
): Promise<number> {
  if (request.folderId !== null) {
    return request.folderId;
  }
  const root = await ensureRootFolderInTx(tx, request.clientId, MATERIAL_ROOT_FOLDER);
  const folder = await insertFolderInTx(tx, {
    clientId: request.clientId,
    parent: root,
    name: folderNameFor(request.title),
    onTaken: 'suffix',
  });
  await tx
    .update(materialRequests)
    .set({ folderId: folder.id })
    .where(eq(materialRequests.id, request.id));
  return folder.id;
}

/**
 * "Enviar ao cliente" (A-D19, A-D22): rascunho → aberto, cria a pasta do pedido na biblioteca do
 * cliente, grava `MaterialRequested` para quem envia pelo portal e, depois do commit, manda o
 * e-mail `material-requested` e o push. Sem ninguém do cliente que possa responder, o pedido abre
 * assim mesmo e a mensagem diz o próximo passo.
 */
export async function sendMaterialRequest(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ request: MaterialRequestRow; message: string; recipients: number }> {
  const actor = requireContextUser(ctx);
  const { requestUlid } = parseInput(materialRequestRefSchema, input);
  const found = await findMaterialRequestByUlid(requestUlid);
  assertCan(ctx, materialRequestPolicy, 'send', found.request);
  assertClientActive(found.client.active);

  const outcome = await withTransaction(async (tx) => {
    const before = await lockMaterialRequest(tx, found.request.id);
    if (before.status !== MaterialRequestStatus.Draft) {
      throw new ConflictError(MATERIAL_MESSAGES.alreadySent);
    }
    const items = await itemsOfRequest(tx, before.id);
    if (items.length === 0) {
      throw new ValidationError({}, MATERIAL_MESSAGES.itemsRequired);
    }
    assertDueNotPast(before.dueOn, displayTimezone(found.client.timezone), now, 'general');
    const folderId = await ensureRequestFolderInTx(tx, before);
    const [request] = await tx
      .update(materialRequests)
      .set({
        status: MaterialRequestStatus.Open,
        sentAt: now,
        sentBy: actor.id,
        folderId,
        reminderStage: 0,
      })
      .where(eq(materialRequests.id, before.id))
      .returning();
    if (request === undefined) {
      throw new NotFoundError(MATERIAL_MESSAGES.requestNotFound);
    }
    await auditWebappChange(tx, {
      model: 'MaterialRequest',
      event: 'updated',
      subjectId: request.id,
      clientId: request.clientId,
      before,
      after: request,
      causer: ctx,
    });
    const recipients = await clientSendersOf(tx, request.clientId);
    await recordRequestedNotifications(tx, recipients, found.client, request);
    return { request, recipients, items };
  });

  await sendRequestedNotices({
    recipients: outcome.recipients,
    client: found.client,
    request: outcome.request,
    items: outcome.items.map((item) => item.label),
  });
  return {
    request: outcome.request,
    recipients: outcome.recipients.length,
    message:
      outcome.recipients.length > 0
        ? MATERIAL_MESSAGES.sent(outcome.request.title)
        : MATERIAL_MESSAGES.sentNoRecipient(outcome.request.title),
  };
}

function assertChangeable(request: MaterialRequestRow): void {
  if (request.status === MaterialRequestStatus.Canceled) {
    throw new ConflictError(MATERIAL_MESSAGES.canceledAgency);
  }
  if (request.status === MaterialRequestStatus.Completed) {
    throw new ConflictError(MATERIAL_MESSAGES.completedAgency);
  }
}

/** "Cancelar" (rascunho ou aberto): o cliente não vê mais os itens pendentes; os arquivos ficam. */
export async function cancelMaterialRequest(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ request: MaterialRequestRow; message: string }> {
  const { requestUlid } = parseInput(materialRequestRefSchema, input);
  const found = await findMaterialRequestByUlid(requestUlid);
  assertCan(ctx, materialRequestPolicy, 'update', found.request);
  return withTransaction(async (tx) => {
    const before = await lockMaterialRequest(tx, found.request.id);
    assertChangeable(before);
    const [request] = await tx
      .update(materialRequests)
      .set({ status: MaterialRequestStatus.Canceled, canceledAt: now })
      .where(eq(materialRequests.id, before.id))
      .returning();
    if (request === undefined) {
      throw new NotFoundError(MATERIAL_MESSAGES.requestNotFound);
    }
    await auditWebappChange(tx, {
      model: 'MaterialRequest',
      event: 'updated',
      subjectId: request.id,
      clientId: request.clientId,
      before,
      after: request,
      causer: ctx,
    });
    return { request, message: MATERIAL_MESSAGES.canceledDone(request.title) };
  });
}

/** "Concluir" (A-D23): a agência fecha o pedido aberto mesmo com item sem conferir. */
export async function completeMaterialRequest(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ request: MaterialRequestRow; message: string }> {
  const { requestUlid } = parseInput(materialRequestRefSchema, input);
  const found = await findMaterialRequestByUlid(requestUlid);
  assertCan(ctx, materialRequestPolicy, 'review', found.request);
  return withTransaction(async (tx) => {
    const before = await lockMaterialRequest(tx, found.request.id);
    assertChangeable(before);
    if (before.status !== MaterialRequestStatus.Open) {
      throw new ConflictError(MATERIAL_MESSAGES.notOpen);
    }
    const [request] = await tx
      .update(materialRequests)
      .set({ status: MaterialRequestStatus.Completed, completedAt: now })
      .where(eq(materialRequests.id, before.id))
      .returning();
    if (request === undefined) {
      throw new NotFoundError(MATERIAL_MESSAGES.requestNotFound);
    }
    await auditWebappChange(tx, {
      model: 'MaterialRequest',
      event: 'updated',
      subjectId: request.id,
      clientId: request.clientId,
      before,
      after: request,
      causer: ctx,
    });
    return { request, message: MATERIAL_MESSAGES.completedDone(request.title) };
  });
}
