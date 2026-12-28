import 'server-only';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import { moduleGrantedSql, rolesWithPermission } from '@/server/authz/modules';
import type { DbOrTx } from '@/server/db/client';
import { clientUser, NotificationType, users } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';
import { byName } from '@/server/modules/clients/queries';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { insertNotification } from '@/server/modules/notifications/records';
import { AppModule, RoleName, UserType, WebappPermission } from '@/shared/enums';
import { CONSENT_ROUTES, consentDateLabel } from '@/shared/rules/consents';
import {
  imageConsentExpiredPush,
  imageConsentExpiringPush,
  imageConsentRevokedPush,
} from '@/shared/rules/push';

/**
 * Avisos das autorizações de imagem (ESPEC-FASE-5, C.6 e A.5): só para quem cuida das autorizações
 * do cliente (`consents.manage`) e tem o módulo Calendário e posts (P-D14). A linha em
 * `notifications` é gravada na transação de quem avisa, com `client_ulid`, `consent_ulid` e
 * contagens (a exclusão LGPD apaga pelo `client_ulid`); e-mail e push saem depois do commit pelo
 * `MailOutbox`, com o `clientUlid` como marcador. **Nunca** nome de quem aparece no termo
 * (CFM-D11).
 */

export interface ConsentRecipient {
  id: number;
  name: string;
  email: string;
}

export interface ConsentNoticeRef {
  client: { ulid: string; name: string };
  consentUlid: string;
}

const activeUser = and(eq(users.isActive, true), isNull(users.deletedAt));

/**
 * Quem cuida das autorizações do cliente: conta da agência ativa, com papel que tem
 * `consents.manage`, o módulo `conteudo` e que alcança o cliente (owner e admin, todos; o gestor,
 * se vinculado).
 */
export async function consentManagersOf(db: DbOrTx, clientId: number): Promise<ConsentRecipient[]> {
  const roles = rolesWithPermission(WebappPermission.ConsentsManage).filter(
    (role) => RoleName.userType(role) === UserType.Agency,
  );
  if (roles.length === 0) {
    return [];
  }
  const reachesAll = (role: (typeof roles)[number]) =>
    role === RoleName.Owner || role === RoleName.Admin;
  const everyClient = roles.filter(reachesAll);
  const linkedOnly = roles.filter((role) => !reachesAll(role));
  const linked = db
    .select({ userId: clientUser.userId })
    .from(clientUser)
    .where(eq(clientUser.clientId, clientId));
  const reach = or(
    everyClient.length === 0 ? undefined : inArray(users.role, everyClient),
    linkedOnly.length === 0
      ? undefined
      : and(inArray(users.role, linkedOnly), inArray(users.id, linked)),
  );
  return db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(
      and(
        eq(users.type, UserType.Agency),
        activeUser,
        moduleGrantedSql(users.modules, AppModule.Conteudo),
        reach,
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
}

export function consentUrl(clientUlid: string, consentUlid: string): string {
  return `${getEnv().APP_URL}${CONSENT_ROUTES.show(clientUlid, consentUlid)}`;
}

export type ConsentNoticeKind = 'revoked' | 'expiring' | 'expired';

const NOTIFICATION_TYPE: Readonly<Record<ConsentNoticeKind, NotificationType>> = Object.freeze({
  revoked: NotificationType.ImageConsentRevoked,
  expiring: NotificationType.ImageConsentExpiring,
  expired: NotificationType.ImageConsentExpired,
});

export interface ConsentNoticeCounts {
  /** Posts que voltaram a rascunho (revogado, vencido) ou que dependem (vencendo). */
  postCount: number;
  takedownCount: number;
  validUntil: string | null;
}

/** Uma linha em `notifications` por destinatário, na transação de quem avisa. */
export async function recordConsentNotifications(
  tx: DbOrTx,
  kind: ConsentNoticeKind,
  recipients: readonly ConsentRecipient[],
  ref: ConsentNoticeRef,
  counts: ConsentNoticeCounts,
): Promise<void> {
  for (const person of recipients) {
    await insertNotification(tx, NOTIFICATION_TYPE[kind], person.id, {
      client_ulid: ref.client.ulid,
      consent_ulid: ref.consentUlid,
      post_count: counts.postCount,
      takedown_count: counts.takedownCount,
      ...(counts.validUntil === null ? {} : { valid_until: counts.validUntil }),
    });
  }
}

/** Depois do commit: o e-mail e o push do aviso para cada destinatário. */
export async function sendConsentNotices(
  kind: ConsentNoticeKind,
  recipients: readonly ConsentRecipient[],
  ref: ConsentNoticeRef,
  counts: ConsentNoticeCounts,
): Promise<{ queued: number; failed: number }> {
  if (recipients.length === 0) {
    return { queued: 0, failed: 0 };
  }
  const outbox = new MailOutbox();
  const about = { clientUlid: ref.client.ulid };
  const url = consentUrl(ref.client.ulid, ref.consentUlid);
  const pushInput = {
    clientName: ref.client.name,
    clientUlid: ref.client.ulid,
    consentUlid: ref.consentUlid,
    postCount: counts.postCount,
  };
  for (const person of recipients) {
    const common = {
      recipientName: person.name,
      clientName: ref.client.name,
      consentUlid: ref.consentUlid,
      consentUrl: url,
    };
    if (kind === 'revoked') {
      outbox.add(
        'consent-revoked',
        person.email,
        { ...common, draftedCount: counts.postCount, takedownCount: counts.takedownCount },
        about,
      );
      outbox.push(person.id, imageConsentRevokedPush(pushInput), about);
    } else if (kind === 'expiring' && counts.validUntil !== null) {
      outbox.add(
        'consent-expiring',
        person.email,
        { ...common, validUntil: counts.validUntil, postCount: counts.postCount },
        about,
      );
      outbox.push(
        person.id,
        imageConsentExpiringPush({
          ...pushInput,
          validUntilLabel: consentDateLabel(counts.validUntil),
        }),
        about,
      );
    } else if (kind === 'expired' && counts.validUntil !== null) {
      outbox.add(
        'consent-expired',
        person.email,
        {
          ...common,
          validUntil: counts.validUntil,
          draftedCount: counts.postCount,
          takedownCount: counts.takedownCount,
        },
        about,
      );
      outbox.push(person.id, imageConsentExpiredPush(pushInput), about);
    }
  }
  const result = await outbox.flush();
  if (result.mails.failed > 0 || result.pushes.failed > 0) {
    logger.warn(
      { consent_ulid: ref.consentUlid, kind, mails: result.mails, pushes: result.pushes },
      'Aviso de autorização de imagem gravado, mas parte dos avisos não entrou na fila',
    );
  }
  return result.mails;
}
