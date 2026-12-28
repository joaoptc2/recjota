import 'server-only';
import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { moduleGrantedSql } from '@/server/authz/modules';
import { rolesHavePermission, WebappPermission } from '@/server/authz/permissions';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import { clients, financeRecurrences, NotificationType, users } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import type { Logger } from '@/server/lib/logger';
import { receivesAgencyPush } from '@/server/modules/approvals/records';
import { byName } from '@/server/modules/clients/queries';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import type { Recipient } from '@/server/modules/notifications/recipients';
import { insertNotification } from '@/server/modules/notifications/records';
import {
  AppModule,
  FinanceAdjustmentIndex,
  FinanceRecurrenceStatus,
  RoleName,
  UserType,
} from '@/shared/enums';
import { FINANCE_ROUTES } from '@/shared/finance-view';
import { recurrenceAlertsDue } from '@/shared/rules/finance';
import { type RecurrenceAlertKind, recurrenceAlertTexts } from '@/shared/rules/finance-recurrence';
import { PUSH_LIMITS } from '@/shared/rules/push';
import { limitText } from '@/shared/rules/text';

/**
 * Avisos de 30 dias do fee mensal (ESPEC-FASES-2-4, H.2.2-B e H.8, passo 3 da rotina
 * `financeiro-diario`; passo F4-5): o reajuste (fee com índice e mês de reajuste) e o fim (fee com
 * último mês), cada um **uma vez só por competência**. A reivindicação é o próprio
 * `UPDATE … SET adjustment_alerted_for = c WHERE … adjustment_alerted_for IS DISTINCT FROM c
 * RETURNING`: duas rotinas ao mesmo tempo, ou a mesma de novo, nunca mandam o aviso duas vezes.
 *
 * Quem recebe: quem tem `finance.manage` (owner e admin ativos) — notificação no banco (na
 * transação da reivindicação, com o `client_ulid`), e-mail `finance-recurrence-alert` e push, os
 * dois depois do commit e com o `clientUlid` (marcador da exclusão LGPD). O push só vai a quem
 * recebe push da agência (`receivesAgencyPush`, como nos outros avisos de rotina). Fee encerrado
 * ou de cliente arquivado não avisa. O nome do cliente vai só para o aviso; o resultado e o log
 * levam contagens e ULIDs.
 */

export interface RecurrenceAlertsResult {
  adjustment: number;
  end: number;
  failed: number;
}

/**
 * Quem tem `finance.manage`: os papéis da matriz, ativos, da agência, com o módulo Financeiro
 * (ESPEC-FASE-5, P-D14; o proprietário nunca é cortado), por nome.
 */
export async function financeManagers(db: DbOrTx): Promise<Recipient[]> {
  const roles = RoleName.values.filter((role) =>
    rolesHavePermission([role], WebappPermission.FinanceManage),
  );
  if (roles.length === 0) {
    return [];
  }
  return db
    .select({ id: users.id, name: users.name, email: users.email, type: users.type })
    .from(users)
    .where(
      and(
        eq(users.type, UserType.Agency),
        eq(users.isActive, true),
        isNull(users.deletedAt),
        inArray(users.role, roles),
        moduleGrantedSql(users.modules, AppModule.Financeiro),
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
}

const ALERT_COLUMN = {
  adjustment: financeRecurrences.adjustmentAlertedFor,
  end: financeRecurrences.endAlertedFor,
} as const;

/**
 * Reivindica o aviso (`… IS DISTINCT FROM … RETURNING`) e, se ganhou, grava as notificações e põe
 * e-mail e push na caixa de saída. Devolve se o aviso saiu desta execução.
 */
async function claimAndNotify(
  candidate: { id: number; ulid: string; clientUlid: string; clientName: string },
  kind: RecurrenceAlertKind,
  competence: string,
  outbox: MailOutbox,
): Promise<boolean> {
  return withTransaction(async (tx) => {
    const column = ALERT_COLUMN[kind];
    const [claimed] = await tx
      .update(financeRecurrences)
      .set(
        kind === 'adjustment'
          ? { adjustmentAlertedFor: competence }
          : { endAlertedFor: competence },
      )
      .where(
        and(
          eq(financeRecurrences.id, candidate.id),
          ne(financeRecurrences.status, FinanceRecurrenceStatus.Ended),
          sql`${column} is distinct from ${competence}::date`,
        ),
      )
      .returning({ id: financeRecurrences.id });
    if (claimed === undefined) {
      return false;
    }
    const texts = recurrenceAlertTexts(kind, candidate.clientName, competence);
    const feePath = FINANCE_ROUTES.fee(candidate.ulid);
    const feeUrl = new URL(feePath, getEnv().APP_URL).toString();
    for (const person of await financeManagers(tx)) {
      await insertNotification(tx, NotificationType.FinanceRecurrenceAlert, person.id, {
        kind,
        competence,
        recurrence_ulid: candidate.ulid,
        client_ulid: candidate.clientUlid,
        client_name: candidate.clientName,
        mensagem: texts.message,
      });
      outbox.add(
        'finance-recurrence-alert',
        person.email,
        {
          recipientName: person.name,
          clientName: candidate.clientName,
          kind,
          competence,
          recurrenceUlid: candidate.ulid,
          feeUrl,
        },
        { clientUlid: candidate.clientUlid },
      );
      if (await receivesAgencyPush(person.id, tx)) {
        outbox.push(
          person.id,
          {
            title: limitText(texts.pushTitle, PUSH_LIMITS.title),
            body: limitText(texts.message, PUSH_LIMITS.body),
            url: feePath,
            tag: `fee-${kind === 'adjustment' ? 'reajuste' : 'fim'}-${candidate.ulid}`.slice(
              0,
              PUSH_LIMITS.tag,
            ),
          },
          { clientUlid: candidate.clientUlid },
        );
      }
    }
    return true;
  });
}

/** Os avisos devidos hoje (passo 3 da rotina diária). */
export async function sendRecurrenceAlerts(options: {
  today: string;
  logger: Logger;
}): Promise<RecurrenceAlertsResult> {
  const { today, logger } = options;
  const candidates = await getDb()
    .select({
      id: financeRecurrences.id,
      ulid: financeRecurrences.ulid,
      status: financeRecurrences.status,
      startsOn: financeRecurrences.startsOn,
      endsOn: financeRecurrences.endsOn,
      adjustmentMonth: financeRecurrences.adjustmentMonth,
      adjustmentIndex: financeRecurrences.adjustmentIndex,
      adjustmentAlertedFor: financeRecurrences.adjustmentAlertedFor,
      endAlertedFor: financeRecurrences.endAlertedFor,
      clientUlid: clients.ulid,
      clientName: clients.name,
    })
    .from(financeRecurrences)
    .innerJoin(clients, and(eq(clients.id, financeRecurrences.clientId), isNull(clients.deletedAt)))
    .where(
      and(
        tenantScope(systemContext(), financeRecurrences.clientId),
        ne(financeRecurrences.status, FinanceRecurrenceStatus.Ended),
        or(
          and(
            ne(financeRecurrences.adjustmentIndex, FinanceAdjustmentIndex.None),
            isNotNull(financeRecurrences.adjustmentMonth),
          ),
          isNotNull(financeRecurrences.endsOn),
        ),
      ),
    )
    .orderBy(asc(financeRecurrences.id));

  const result: RecurrenceAlertsResult = { adjustment: 0, end: 0, failed: 0 };
  for (const candidate of candidates) {
    const due = recurrenceAlertsDue({
      status: candidate.status,
      startsOn: candidate.startsOn,
      endsOn: candidate.endsOn,
      adjustmentMonth: candidate.adjustmentMonth,
      hasAdjustmentIndex: candidate.adjustmentIndex !== FinanceAdjustmentIndex.None,
      adjustmentAlertedFor: candidate.adjustmentAlertedFor,
      endAlertedFor: candidate.endAlertedFor,
      today,
    });
    for (const kind of ['adjustment', 'end'] as const) {
      const competence = due[kind];
      if (competence === null) {
        continue;
      }
      const outbox = new MailOutbox();
      try {
        if (await claimAndNotify(candidate, kind, competence, outbox)) {
          result[kind] += 1;
          const flushed = await outbox.flush();
          if (flushed.mails.failed > 0 || flushed.pushes.failed > 0) {
            logger.warn(
              { recurrence_ulid: candidate.ulid, aviso: kind, mails: flushed.mails },
              'Rotina do financeiro: parte dos avisos do fee não entrou na fila (o aviso já foi gravado)',
            );
          }
        }
      } catch (error) {
        result.failed += 1;
        logger.warn(
          { err: error, recurrence_ulid: candidate.ulid, aviso: kind },
          'Rotina do financeiro: o aviso do fee ficou para a próxima execução',
        );
      }
    }
  }
  return result;
}
