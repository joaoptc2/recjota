import 'server-only';
import { and, asc, between, eq, isNotNull, isNull, lt } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import { clients, materialRequestItems, materialRequests } from '@/server/db/schema';
import { createLogger, type Logger } from '@/server/lib/logger';
import { displayTimezone } from '@/server/modules/clients/queries';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import {
  restoreInvalidMessage,
  restoreListState,
  restorePendingMessage,
} from '@/server/modules/publishing/restore-list';
import { MaterialItemStatus, MaterialRequestStatus } from '@/shared/enums';
import {
  dueMaterialReminderStage,
  MATERIAL_REMINDER_STAGES,
  MATERIAL_REMINDERS_BATCH,
  materialReminderKind,
  materialReminderWindow,
} from '@/shared/rules/material-requests';
import { portalRequestUrl } from './notify';
import { clientSendersOf } from './recipients';

const moduleLog = createLogger({ component: 'material-requests' });

/**
 * Lembretes do prazo dos pedidos de material (ESPEC-FASE-5, FA.6, `lembrar-pedidos`; a função é da
 * trilha A2 e a agenda, `40 * * * *`, da X2). Pedidos abertos com prazo; estágios 2 dias antes, no
 * dia e 2 dias depois, às 09:00 no fuso do cliente, com um dia de tolerância
 * (`dueMaterialReminderStage`: o prazo vale até 23:59:59 do `due_on`). E-mail `material-reminder`
 * com o link do portal (sem token) para quem envia pelo portal.
 *
 * - Contexto de sistema explícito; candidatos lidos sem trava, na janela de datas que pode ter
 *   estágio vencido agora, no máximo `MATERIAL_REMINDERS_BATCH` por passada.
 * - **Reivindicação** do estágio (revisão adversarial): `UPDATE … SET reminder_stage = n WHERE id
 *   = $1 AND reminder_stage < n RETURNING`. Duas execuções ao mesmo tempo, ou a mesma rodada de
 *   novo, nunca mandam o mesmo lembrete duas vezes; o estágio pulado (0 → 2) também casa.
 * - Sem item faltando (tudo respondido) ou sem ninguém do cliente para avisar: pula sem marcar.
 * - Para enquanto a lista do `posts:before-restore` estiver pendente ou ilegível (o banco pode ter
 *   voltado; um pedido cancelado depois do ponto voltaria a lembrar), com o motivo no log.
 * - O resultado tem **só contagens** (`withoutClientText`): título, nome e e-mail vão só para o log.
 */
export interface MaterialReminderResult {
  reminded: number;
  emails: number;
  skipped: number;
  failed: number;
  suspended: 'pending' | 'invalid' | null;
}

export async function remindMaterialRequests(
  now: Date = new Date(),
  options: { logger?: Logger } = {},
): Promise<MaterialReminderResult> {
  const log = options.logger ?? moduleLog;
  const result: MaterialReminderResult = {
    reminded: 0,
    emails: 0,
    skipped: 0,
    failed: 0,
    suspended: null,
  };
  const restore = await restoreListState();
  if (restore.kind !== 'none') {
    const why =
      restore.kind === 'pending' ? restorePendingMessage(restore.list) : restoreInvalidMessage();
    log.warn({ rotina: 'lembrar-pedidos' }, `Lembretes dos pedidos de material parados. ${why}`);
    result.suspended = restore.kind;
    return result;
  }

  const ctx = systemContext();
  const window = materialReminderWindow(now);
  const lastStage = MATERIAL_REMINDER_STAGES.length;
  const candidates = await getDb()
    .select({
      id: materialRequests.id,
      dueOn: materialRequests.dueOn,
      stage: materialRequests.reminderStage,
      clientId: materialRequests.clientId,
      timezone: clients.timezone,
    })
    .from(materialRequests)
    .innerJoin(clients, and(eq(clients.id, materialRequests.clientId), isNull(clients.deletedAt)))
    .where(
      and(
        tenantScope(ctx, materialRequests.clientId),
        eq(materialRequests.status, MaterialRequestStatus.Open),
        isNotNull(materialRequests.dueOn),
        between(materialRequests.dueOn, window.from, window.to),
        lt(materialRequests.reminderStage, lastStage),
      ),
    )
    .orderBy(asc(materialRequests.dueOn), asc(materialRequests.id))
    .limit(MATERIAL_REMINDERS_BATCH);

  for (const candidate of candidates) {
    if (candidate.dueOn === null) continue;
    const stage = dueMaterialReminderStage({
      now,
      dueOn: candidate.dueOn,
      timeZone: displayTimezone(candidate.timezone),
      currentStage: candidate.stage,
    });
    if (stage === null) {
      continue;
    }
    try {
      const sent = await remindOne(candidate.id, candidate.clientId, stage);
      if (sent === null) {
        result.skipped += 1;
      } else {
        result.reminded += 1;
        result.emails += sent;
      }
    } catch (error) {
      result.failed += 1;
      log.warn(
        { err: error, material_request_id: candidate.id },
        'Lembrete do pedido de material não enviado (tenta de novo na próxima hora).',
      );
    }
  }
  if (result.reminded > 0 || result.failed > 0) {
    log.info(
      { reminded: result.reminded, emails: result.emails, failed: result.failed },
      `${result.emails} lembrete(s) de pedido de material enviado(s).`,
    );
  }
  return result;
}

/** Um pedido: confere o que falta e quem recebe, reivindica o estágio e manda depois do commit. */
async function remindOne(
  requestId: number,
  clientId: number,
  stage: number,
): Promise<number | null> {
  const db = getDb();
  const recipients = await clientSendersOf(db, clientId);
  if (recipients.length === 0) {
    return null;
  }
  const outbox = new MailOutbox();
  const claimed = await withTransaction(async (tx) => {
    const [request] = await tx
      .update(materialRequests)
      .set({ reminderStage: stage })
      .where(
        and(
          eq(materialRequests.id, requestId),
          eq(materialRequests.status, MaterialRequestStatus.Open),
          lt(materialRequests.reminderStage, stage),
        ),
      )
      .returning();
    if (request === undefined) {
      return null;
    }
    const missing = await tx
      .select({ label: materialRequestItems.label })
      .from(materialRequestItems)
      .where(
        and(
          eq(materialRequestItems.requestId, request.id),
          eq(materialRequestItems.status, MaterialItemStatus.Pending),
        ),
      )
      .orderBy(asc(materialRequestItems.position), asc(materialRequestItems.id));
    if (missing.length === 0) {
      // Tudo respondido: nada a lembrar. Desfaz a reivindicação (o estágio não foi usado).
      throw new NothingMissing();
    }
    const [client] = await tx
      .select({ ulid: clients.ulid, name: clients.name })
      .from(clients)
      .where(and(eq(clients.id, request.clientId), isNull(clients.deletedAt)))
      .for('key share')
      .limit(1);
    if (client === undefined) {
      throw new NothingMissing();
    }
    const portalUrl = portalRequestUrl(request.ulid);
    for (const person of recipients) {
      outbox.add(
        'material-reminder',
        person.email,
        {
          recipientName: person.name,
          clientName: client.name,
          requestTitle: request.title,
          requestUlid: request.ulid,
          dueOn: request.dueOn,
          items: missing.map((item) => item.label),
          stage: materialReminderKind(stage),
          portalUrl,
        },
        { clientUlid: client.ulid },
      );
    }
    return recipients.length;
  }).catch((error: unknown) => {
    if (error instanceof NothingMissing) {
      return null;
    }
    throw error;
  });
  if (claimed !== null) {
    await outbox.flush();
  }
  return claimed;
}

class NothingMissing extends Error {
  constructor() {
    super('Pedido sem item faltando');
    this.name = 'NothingMissing';
  }
}
