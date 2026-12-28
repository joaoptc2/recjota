import 'server-only';
import type { DbOrTx } from '@/server/db/client';
import { NotificationType } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { insertNotification } from '@/server/modules/notifications/records';
import { MATERIAL_ROUTES, shortDueLabel } from '@/shared/rules/material-requests';
import {
  materialItemMarkedPush,
  materialRequestedPush,
  materialRequestReadyPush,
} from '@/shared/rules/push';
import type { MaterialRecipient } from './recipients';

/**
 * Avisos dos pedidos de material (ESPEC-FASE-5, A-D19, A-D24, A-D25 e A.5). A linha em
 * `notifications` é gravada na transação de quem avisa (com `client_ulid` no `data`, para a exclusão
 * LGPD achar); e-mail e push saem pelo `MailOutbox` depois do commit, com o `clientUlid` como
 * marcador. Redis fora não desfaz o que foi gravado: só o log (sem destinatário).
 */

export interface MaterialClientRef {
  ulid: string;
  name: string;
}

export interface MaterialRequestRef {
  ulid: string;
  title: string;
  dueOn: string | null;
}

export function portalRequestUrl(requestUlid: string): string {
  return `${getEnv().APP_URL}${MATERIAL_ROUTES.portalShow(requestUlid)}`;
}

export function panelRequestUrl(requestUlid: string): string {
  return `${getEnv().APP_URL}${MATERIAL_ROUTES.show(requestUlid)}`;
}

/** `MaterialRequested` para cada pessoa do cliente que envia (na transação do envio). */
export async function recordRequestedNotifications(
  tx: DbOrTx,
  recipients: readonly MaterialRecipient[],
  client: MaterialClientRef,
  request: MaterialRequestRef,
): Promise<void> {
  for (const person of recipients) {
    await insertNotification(tx, NotificationType.MaterialRequested, person.id, {
      client_ulid: client.ulid,
      request_ulid: request.ulid,
      title: request.title,
      due_on: request.dueOn,
    });
  }
}

/** Depois do commit do envio: e-mail `material-requested` e push para quem envia no portal. */
export async function sendRequestedNotices(input: {
  recipients: readonly MaterialRecipient[];
  client: MaterialClientRef;
  request: MaterialRequestRef & { message: string | null };
  items: readonly string[];
}): Promise<{ queued: number; failed: number }> {
  const outbox = new MailOutbox();
  const about = { clientUlid: input.client.ulid };
  const portalUrl = portalRequestUrl(input.request.ulid);
  for (const person of input.recipients) {
    outbox.add(
      'material-requested',
      person.email,
      {
        recipientName: person.name,
        clientName: input.client.name,
        requestTitle: input.request.title,
        requestUlid: input.request.ulid,
        dueOn: input.request.dueOn,
        items: [...input.items],
        message: input.request.message,
        portalUrl,
      },
      about,
    );
    outbox.push(
      person.id,
      materialRequestedPush({
        clientName: input.client.name,
        requestTitle: input.request.title,
        requestUlid: input.request.ulid,
        dueLabel: input.request.dueOn === null ? null : shortDueLabel(input.request.dueOn),
      }),
      about,
    );
  }
  const result = await outbox.flush();
  if (result.mails.failed > 0 || result.pushes.failed > 0) {
    logger.warn(
      { request_ulid: input.request.ulid, mails: result.mails, pushes: result.pushes },
      'Pedido de material enviado, mas parte dos avisos não entrou na fila',
    );
  }
  return result.mails;
}

/** `MaterialItemMarked` (e, se pronto, `MaterialRequestReady`) para a equipe, na transação. */
export async function recordMarkedNotifications(
  tx: DbOrTx,
  recipients: readonly MaterialRecipient[],
  input: {
    client: MaterialClientRef;
    request: MaterialRequestRef;
    itemUlid: string;
    outcome: 'sent' | 'unavailable';
    ready: boolean;
  },
): Promise<void> {
  for (const person of recipients) {
    await insertNotification(tx, NotificationType.MaterialItemMarked, person.id, {
      client_ulid: input.client.ulid,
      request_ulid: input.request.ulid,
      item_ulid: input.itemUlid,
      outcome: input.outcome,
    });
    if (input.ready) {
      await insertNotification(tx, NotificationType.MaterialRequestReady, person.id, {
        client_ulid: input.client.ulid,
        request_ulid: input.request.ulid,
      });
    }
  }
}

/**
 * Depois do commit da marcação: push "{quem} respondeu um item" à equipe; quando todos os
 * obrigatórios chegaram (e não tinham chegado antes), e-mail `material-ready` e o push de pronto.
 */
export async function sendMarkedNotices(input: {
  recipients: readonly MaterialRecipient[];
  client: MaterialClientRef;
  request: MaterialRequestRef;
  itemLabel: string;
  markerName: string | null;
  outcome: 'sent' | 'unavailable';
  ready: boolean;
  arrivedItems: readonly string[];
}): Promise<void> {
  if (input.recipients.length === 0) {
    return;
  }
  const outbox = new MailOutbox();
  const about = { clientUlid: input.client.ulid };
  for (const person of input.recipients) {
    outbox.push(
      person.id,
      materialItemMarkedPush({
        clientName: input.client.name,
        requestTitle: input.request.title,
        requestUlid: input.request.ulid,
        itemLabel: input.itemLabel,
        markerName: input.markerName,
        outcome: input.outcome,
      }),
      about,
    );
    if (input.ready) {
      outbox.add(
        'material-ready',
        person.email,
        {
          recipientName: person.name,
          clientName: input.client.name,
          requestTitle: input.request.title,
          requestUlid: input.request.ulid,
          items: [...input.arrivedItems],
          requestUrl: panelRequestUrl(input.request.ulid),
        },
        about,
      );
      outbox.push(
        person.id,
        materialRequestReadyPush({
          clientName: input.client.name,
          requestTitle: input.request.title,
          requestUlid: input.request.ulid,
        }),
        about,
      );
    }
  }
  const result = await outbox.flush();
  if (result.mails.failed > 0 || result.pushes.failed > 0) {
    logger.warn(
      { request_ulid: input.request.ulid, mails: result.mails, pushes: result.pushes },
      'Item do pedido de material respondido, mas parte dos avisos não entrou na fila',
    );
  }
}
