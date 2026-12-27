import 'server-only';
import { eq } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { materialRequestItemPolicy } from '@/server/authz/policies';
import type { MaterialRequestItemRecord } from '@/server/authz/policies/records';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { materialRequestItems, materialRequests } from '@/server/db/schema';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { MaterialItemKind, MaterialItemStatus, MaterialRequestStatus } from '@/shared/enums';
import {
  clientCanChangeItem,
  isReadyForReview,
  MATERIAL_MESSAGES,
  MATERIAL_REVIEW_STATUS,
  reviewAllowed,
  shouldAutoComplete,
} from '@/shared/rules/material-requests';
import {
  materialMarkSchema,
  materialOnBehalfSchema,
  materialReviewSchema,
} from '@/shared/schemas/material-requests';
import { recordMarkedNotifications, sendMarkedNotices } from '../notify';
import { agencyNoticeRecipients } from '../recipients';
import {
  filesOfItem,
  findMaterialItemByUlid,
  type ItemWithRequest,
  itemsOfRequest,
  lockMaterialItem,
  lockMaterialRequest,
  type MaterialRequestItemRow,
  type MaterialRequestRow,
} from '../records';

/**
 * Itens do pedido de material (ESPEC-FASE-5, A-D20 a A-D25; FA.4; trilha A2): o cliente responde
 * ("Marcar como enviado", "Não tenho isso"), a agência confere ("Aceitar", "Pedir de novo",
 * "Dispensar") ou registra em nome do cliente o que chegou por fora. Travas na ordem global (A.8):
 * pedido → item; o pedido é travado `FOR UPDATE` para a conclusão automática e o "pronto para
 * conferir" serem calculados uma vez só, mesmo com dois itens respondidos ao mesmo tempo.
 */

/** Forma que as policies dos itens recebem. */
export function itemRecord(
  found: Pick<ItemWithRequest, 'item' | 'request'>,
): MaterialRequestItemRecord {
  return {
    request: { clientId: found.request.clientId, status: found.request.status },
    status: found.item.status,
  };
}

function assertClientActive(found: ItemWithRequest): void {
  if (!found.client.active) {
    throw new NotFoundError(MATERIAL_MESSAGES.clientArchived);
  }
}

/** O pedido ainda recebe respostas? Mensagem do portal ou da agência. */
function assertRequestOpen(request: MaterialRequestRow, audience: 'portal' | 'agency'): void {
  if (request.status === MaterialRequestStatus.Canceled) {
    throw new ConflictError(
      audience === 'portal' ? MATERIAL_MESSAGES.canceled : MATERIAL_MESSAGES.canceledAgency,
    );
  }
  if (request.status === MaterialRequestStatus.Completed) {
    throw new ConflictError(
      audience === 'portal' ? MATERIAL_MESSAGES.completed : MATERIAL_MESSAGES.completedAgency,
    );
  }
  if (request.status !== MaterialRequestStatus.Open) {
    throw new NotFoundError(MATERIAL_MESSAGES.requestNotFound);
  }
}

/** O cliente ainda pode mexer no item? (aceito ou dispensado → 409). */
function assertClientCanChange(item: MaterialRequestItemRow): void {
  if (item.status === MaterialItemStatus.Accepted) {
    throw new ConflictError(MATERIAL_MESSAGES.itemAccepted);
  }
  if (!clientCanChangeItem(item.status)) {
    throw new ConflictError(MATERIAL_MESSAGES.itemDismissed);
  }
}

export interface ItemActionResult {
  item: MaterialRequestItemRow;
  request: MaterialRequestRow;
  message: string;
}

/**
 * Conferência da agência (A-D23): "Aceitar" (só o enviado), "Pedir de novo" (volta a pendente com
 * o recado em `agency_note`) e "Dispensar". Todo item obrigatório aceito ou dispensado conclui o
 * pedido na mesma transação.
 */
export async function reviewMaterialItem(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<ItemActionResult & { completed: boolean }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(materialReviewSchema, input);
  const found = await findMaterialItemByUlid(data.itemUlid);
  assertCan(ctx, materialRequestItemPolicy, 'review', itemRecord(found));
  assertClientActive(found);

  return withTransaction(async (tx) => {
    const requestBefore = await lockMaterialRequest(tx, found.request.id);
    assertRequestOpen(requestBefore, 'agency');
    const before = await lockMaterialItem(tx, found.item.id);
    if (!reviewAllowed(before.status, data.outcome)) {
      throw new ConflictError(MATERIAL_MESSAGES.reviewNotAllowed[data.outcome]);
    }
    const [item] = await tx
      .update(materialRequestItems)
      .set({
        status: MATERIAL_REVIEW_STATUS[data.outcome],
        agencyNote: data.outcome === 'redo' ? data.note : (data.note ?? before.agencyNote),
        reviewedBy: actor.id,
        reviewedAt: now,
      })
      .where(eq(materialRequestItems.id, before.id))
      .returning();
    if (item === undefined) {
      throw new NotFoundError(MATERIAL_MESSAGES.itemNotFound);
    }
    let request = requestBefore;
    let completed = false;
    if (data.outcome !== 'redo' && shouldAutoComplete(await itemsOfRequest(tx, requestBefore.id))) {
      const [done] = await tx
        .update(materialRequests)
        .set({ status: MaterialRequestStatus.Completed, completedAt: now })
        .where(eq(materialRequests.id, requestBefore.id))
        .returning();
      if (done !== undefined) {
        request = done;
        completed = true;
        await auditWebappChange(tx, {
          model: 'MaterialRequest',
          event: 'updated',
          subjectId: done.id,
          clientId: done.clientId,
          before: requestBefore,
          after: done,
          causer: ctx,
        });
      }
    }
    const message = completed
      ? MATERIAL_MESSAGES.autoCompleted(item.label, request.title)
      : data.outcome === 'accept'
        ? MATERIAL_MESSAGES.accepted(item.label)
        : data.outcome === 'redo'
          ? MATERIAL_MESSAGES.redone(item.label)
          : MATERIAL_MESSAGES.dismissed(item.label);
    return { item, request, message, completed };
  });
}

/**
 * O cliente responde um item pelo portal (A-D21): "Marcar como enviado" exige arquivo (foto ou
 * vídeo) ou o texto (resposta escrita); "Não tenho isso" leva um recado opcional. Item já
 * conferido → 409. Avisa a equipe (notificação e push) e, quando todos os obrigatórios chegaram pela
 * primeira vez, o e-mail "Pronto para conferir" (A-D25).
 */
export async function markMaterialItem(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<ItemActionResult & { ready: boolean }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(materialMarkSchema, input);
  const found = await findMaterialItemByUlid(data.itemUlid);
  // Quem nem vê o pedido (outro cliente, sem o módulo) → 403; depois as situações (409), e só então
  // a permissão de responder (o visualizador vê, mas não responde).
  assertCan(ctx, materialRequestItemPolicy, 'view', itemRecord(found));
  assertClientActive(found);
  assertRequestOpen(found.request, 'portal');
  assertCan(ctx, materialRequestItemPolicy, 'mark', itemRecord(found));
  assertClientCanChange(found.item);

  const outcome = await withTransaction(async (tx) => {
    const request = await lockMaterialRequest(tx, found.request.id);
    assertRequestOpen(request, 'portal');
    const before = await lockMaterialItem(tx, found.item.id);
    assertClientCanChange(before);
    const itemsBefore = await itemsOfRequest(tx, request.id);
    let responseText: string | null = null;
    if (data.outcome === 'sent') {
      if (before.kind === MaterialItemKind.Media) {
        if ((await filesOfItem(tx, before.id)) === 0) {
          throw new ValidationError({}, MATERIAL_MESSAGES.needsFile);
        }
      } else if (data.text === null) {
        throw ValidationError.field('text', MATERIAL_MESSAGES.needsText);
      } else {
        responseText = data.text;
      }
    } else if (before.kind === MaterialItemKind.Text) {
      responseText = null;
    }
    const [item] = await tx
      .update(materialRequestItems)
      .set({
        status: data.outcome === 'sent' ? MaterialItemStatus.Sent : MaterialItemStatus.Unavailable,
        responseText: before.kind === MaterialItemKind.Text ? responseText : null,
        clientNote: data.note,
        markedBy: actor.id,
        markedAt: now,
      })
      .where(eq(materialRequestItems.id, before.id))
      .returning();
    if (item === undefined) {
      throw new NotFoundError(MATERIAL_MESSAGES.itemNotFound);
    }
    const itemsAfter = itemsBefore.map((row) => (row.id === item.id ? item : row));
    const ready = !isReadyForReview(itemsBefore) && isReadyForReview(itemsAfter);
    const recipients = await agencyNoticeRecipients(tx, {
      clientId: request.clientId,
      createdBy: request.createdBy,
    });
    await recordMarkedNotifications(tx, recipients, {
      client: found.client,
      request,
      itemUlid: item.ulid,
      outcome: data.outcome,
      ready,
    });
    return { item, request, ready, recipients, itemsAfter };
  });

  await sendMarkedNotices({
    recipients: outcome.recipients,
    client: found.client,
    request: outcome.request,
    itemLabel: outcome.item.label,
    markerName: actor.name,
    outcome: data.outcome,
    ready: outcome.ready,
    arrivedItems: outcome.itemsAfter
      .filter((row) => row.status === MaterialItemStatus.Sent)
      .map((row) => row.label),
  });
  return {
    item: outcome.item,
    request: outcome.request,
    ready: outcome.ready,
    message:
      data.outcome === 'sent'
        ? MATERIAL_MESSAGES.markedSent(outcome.item.label)
        : MATERIAL_MESSAGES.markedUnavailable(outcome.item.label),
  };
}

/**
 * "Registrar em nome do cliente" (A-D21): o que chegou por fora (WhatsApp, e-mail) entra como
 * enviado pela agência. Foto ou vídeo: os arquivos sobem antes, pelo próprio item; texto: a
 * resposta digitada. Sem aviso à equipe (foi ela que registrou).
 */
export async function registerMaterialOnBehalf(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<ItemActionResult> {
  const actor = requireContextUser(ctx);
  const data = parseInput(materialOnBehalfSchema, input);
  const found = await findMaterialItemByUlid(data.itemUlid);
  assertCan(ctx, materialRequestItemPolicy, 'review', itemRecord(found));
  assertClientActive(found);

  return withTransaction(async (tx) => {
    const request = await lockMaterialRequest(tx, found.request.id);
    assertRequestOpen(request, 'agency');
    const before = await lockMaterialItem(tx, found.item.id);
    if (!clientCanChangeItem(before.status)) {
      throw new ConflictError(MATERIAL_MESSAGES.itemClosedAgency);
    }
    let responseText: string | null = null;
    if (before.kind === MaterialItemKind.Media) {
      if ((await filesOfItem(tx, before.id)) === 0) {
        throw new ValidationError({}, MATERIAL_MESSAGES.needsFileAgency);
      }
    } else if (data.text === null) {
      throw ValidationError.field('text', MATERIAL_MESSAGES.needsTextAgency);
    } else {
      responseText = data.text;
    }
    const [item] = await tx
      .update(materialRequestItems)
      .set({
        status: MaterialItemStatus.Sent,
        responseText,
        agencyNote: data.note ?? before.agencyNote,
        markedBy: actor.id,
        markedAt: now,
      })
      .where(eq(materialRequestItems.id, before.id))
      .returning();
    if (item === undefined) {
      throw new NotFoundError(MATERIAL_MESSAGES.itemNotFound);
    }
    return { item, request, message: MATERIAL_MESSAGES.onBehalf(item.label) };
  });
}
