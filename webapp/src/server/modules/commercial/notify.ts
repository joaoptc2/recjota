import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { moduleGrantedSql } from '@/server/authz/modules';
import { type DbOrTx, getDb } from '@/server/db/client';
import { type NotificationType, users } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';
import { receivesAgencyPush } from '@/server/modules/approvals/records';
import type { FlushResult, MailOutbox } from '@/server/modules/notifications/outbox';
import { publishingManagers, type Recipient } from '@/server/modules/notifications/recipients';
import { insertNotification } from '@/server/modules/notifications/records';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { AppModule, UserType } from '@/shared/enums';
import type { PushMessage } from '@/shared/rules/push';
import { limitText } from '@/shared/rules/text';
import type { QuoteParty } from './quote-data';
import type { QuoteRow } from './records';

/**
 * Avisos do orçamento à equipe (ESPEC-FASES-2-4, A.13 e G.7; passos C5 e C6): quem recebe, a linha
 * em `notifications` (na transação, com `client_ulid` ou `lead_ulid` para a exclusão LGPD achar) e
 * o push (só com cliente: `MailOutbox.push` exige o marcador do cliente). E-mail e push saem pelo
 * `MailOutbox` depois do commit; Redis fora não desfaz nada (fica no log, com as contagens).
 */

/** Endereço absoluto do orçamento no painel (e-mails da equipe). */
export function quotePanelUrl(quoteUlid: string): string {
  return `${getEnv().APP_URL}${COMMERCIAL_ROUTES.quote(quoteUlid)}`;
}

/** Endereço absoluto do orçamento no portal. */
export function quotePortalUrl(quoteUlid: string): string {
  return `${getEnv().APP_URL}${COMMERCIAL_ROUTES.portalQuote(quoteUlid)}`;
}

const recipientColumns = { id: users.id, name: users.name, email: users.email, type: users.type };

async function activeAgencyUser(db: DbOrTx, userId: number | null): Promise<Recipient | null> {
  if (userId === null) {
    return null;
  }
  const [person] = await db
    .select(recipientColumns)
    .from(users)
    .where(
      and(
        eq(users.id, userId),
        eq(users.isActive, true),
        isNull(users.deletedAt),
        eq(users.type, UserType.Agency),
        // Avisos do Comercial só para quem tem o módulo (ESPEC-FASE-5, P-D14 e A.5).
        moduleGrantedSql(users.modules, AppModule.Comercial),
      ),
    )
    .limit(1);
  return person ?? null;
}

/**
 * A equipe a avisar (A.13): os gestores do cliente (ou owners e admins, sem gestor, ou com o
 * orçamento de contato) mais o responsável pelo orçamento e, no contato, o responsável por ele —
 * sem repetir. Só quem tem o módulo Comercial (ESPEC-FASE-5, P-D14): gestor sem o módulo conta
 * como "sem gestor" e o aviso vai à reserva (o proprietário nunca é cortado).
 */
export async function quoteTeam(
  db: DbOrTx,
  quote: Pick<QuoteRow, 'clientId' | 'ownerUserId' | 'createdBy'>,
  party: QuoteParty,
): Promise<Recipient[]> {
  const team = await publishingManagers(db, quote.clientId, AppModule.Comercial);
  const extra = [quote.ownerUserId, party.lead?.ownerUserId ?? null, quote.createdBy];
  for (const userId of extra) {
    if (userId === null || team.some((person) => person.id === userId)) {
      continue;
    }
    const person = await activeAgencyUser(db, userId);
    if (person !== null) {
      team.push(person);
    }
  }
  return team;
}

/** Os dados da notificação: sempre o ULID do cliente ou do contato (exclusão LGPD). */
export function quoteNotificationData(
  quote: Pick<QuoteRow, 'ulid'>,
  party: QuoteParty,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    quote_ulid: quote.ulid,
    ...(party.client === null ? {} : { client_ulid: party.client.ulid }),
    ...(party.lead === null ? {} : { lead_ulid: party.lead.ulid }),
    ...extra,
  };
}

/** Uma notificação por pessoa da equipe, na transação de quem avisa. */
export async function notifyQuoteTeam(
  db: DbOrTx,
  type: NotificationType,
  team: readonly Recipient[],
  data: Record<string, unknown>,
): Promise<void> {
  for (const person of team) {
    await insertNotification(db, type, person.id, data);
  }
}

/** "Ana Souza aceitou o orçamento 2026/113" (push da equipe, só com cliente). */
export function quoteAcceptedPush(input: {
  signerName: string;
  number: string;
  clientName: string;
  quoteUlid: string;
}): PushMessage {
  return {
    title: limitText(`Orçamento aceito — ${input.clientName}`, 120),
    body: limitText(
      `${input.signerName} aceitou o orçamento ${input.number}. Gere o contrato para mandar para assinatura.`,
      180,
    ),
    url: COMMERCIAL_ROUTES.quote(input.quoteUlid),
    tag: `orcamento-aceito-${input.quoteUlid}`.slice(0, 64),
  };
}

/**
 * Põe na caixa o push da equipe (quem recebe push de agência), só quando o orçamento é de um
 * cliente (o push exige o marcador).
 */
export async function addTeamPush(
  outbox: MailOutbox,
  team: readonly Recipient[],
  party: QuoteParty,
  message: PushMessage,
): Promise<void> {
  if (party.client === null) {
    return;
  }
  for (const person of team) {
    if (await receivesAgencyPush(person.id, getDb())) {
      outbox.push(person.id, message, { clientUlid: party.client.ulid });
    }
  }
}

/** Esvazia a caixa e registra o que não entrou na fila (sem conteúdo no log). */
export async function flushQuoteOutbox(
  outbox: MailOutbox,
  quoteUlid: string,
  what: string,
): Promise<FlushResult> {
  const result = await outbox.flush();
  const jobsFailed = result.jobs?.failed ?? 0;
  if (result.mails.failed > 0 || result.pushes.failed > 0 || jobsFailed > 0) {
    logger.warn(
      { quote_ulid: quoteUlid, mails: result.mails, pushes: result.pushes, jobs: result.jobs },
      `Comercial: ${what} gravado, mas parte dos avisos não entrou na fila`,
    );
  }
  return result;
}
