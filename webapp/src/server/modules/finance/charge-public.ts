import 'server-only';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import { consumeRateLimit, RATE_LIMITS, rateLimitIp } from '@/server/auth/rate-limit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { moduleGrantedSql } from '@/server/authz/modules';
import { rolesHavePermission, WebappPermission } from '@/server/authz/permissions';
import { financeEntryPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import {
  clients,
  clientUser,
  financeCollectionEvents,
  financeEntries,
  financeFiles,
  financeInvoices,
  NotificationType,
  users,
} from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { ConflictError, GoneError, NotFoundError, RateLimitedError } from '@/server/lib/errors';
import { dbClock, requestEvidence } from '@/server/lib/evidence';
import { createLogger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { receivesAgencyPush } from '@/server/modules/approvals/records';
import { byName } from '@/server/modules/clients/queries';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import type { Recipient } from '@/server/modules/notifications/recipients';
import { insertNotification } from '@/server/modules/notifications/records';
import { parsePublicToken } from '@/server/modules/public-links';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import { getStorage } from '@/server/storage';
import {
  AppModule,
  FinanceCollectionKind,
  FinanceCollectionOutcome,
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventSource,
  FinanceEventType,
  FinanceFileKind,
  FinanceInvoiceStatus,
  RoleName,
  UserType,
} from '@/shared/enums';
import {
  FINANCE_ROUTES,
  type FinanceBoletoData,
  type FinanceChargePageData,
  publicDueText,
} from '@/shared/finance-view';
import { agencyToday } from '@/shared/rules/agency-time';
import {
  boletoHost,
  collectibleBalance,
  FINANCE_MESSAGES,
  formatCalendarDate,
  maxDate,
  payerSnoozedUntil,
} from '@/shared/rules/finance';
import {
  CHARGE_MESSAGES,
  type ChargeLinkState,
  chargeLinkState,
  chargeLinkStateMessage,
  payerWhatsAppUrl,
} from '@/shared/rules/finance-charge';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { PUSH_LIMITS } from '@/shared/rules/push';
import { limitText } from '@/shared/rules/text';
import { financePayerNoticeSchema } from '@/shared/schemas/finance';
import { SITE } from '@/shared/site';
import {
  agencyReceiverDocument,
  chargeLinkInvalid,
  chargePixBlock,
  countChargeLinkOpen,
  type FinanceChargeLinkRow,
  findChargeLink,
  lockChargeLink,
} from './charge-links';
import { type FinanceActor, financeActor, recordFinanceEvent } from './events';
import type { FinanceFileDelivery } from './files';
import { entryRecordOf, type FinanceEntryRow, findEntryByUlid, lockEntryById } from './records';
import { financeManagers } from './recurrence-alerts';
import { getFinanceSettings } from './settings';

/**
 * Cobrança sem conta (`/pagar/<token>`; ESPEC-FASES-2-4, H.2.5, H.5 e H.9; passo F4-6) e o "Já
 * paguei" do portal (H.2.6).
 *
 * - `openChargeLink(token)`: o que a página mostra — **só** agência, nome do cliente, código,
 *   descrição, saldo, vencimento, Pix (código e QR com o saldo de agora), boleto (link `https:`,
 *   linha digitável e PDF visível ao cliente) e os arquivos marcados "visível ao cliente". Nunca a
 *   observação interna, outros títulos, recebimentos parciais detalhados, e-mail, telefone ou ULID
 *   de outra entidade. Estados (200): em aberto, pago ("Pago em …"), cancelado, indisponível
 *   (revogado, vencido ou cliente arquivado), limite; token inexistente (ou cliente excluído, que
 *   leva os links em cascata) → `not_found` (a página responde 404). A abertura conta uma vez a
 *   cada 10 minutos e nunca para robô de prévia.
 * - `notifyPayerPaid(token, input)` e `notifyPayerPaidInPortal(ctx, input)`: "Já paguei" — grava
 *   `payer_notice` no histórico de cobrança (com o recado e, no link, o IP), pausa a régua até hoje
 *   + 3 dias (`reminders_snoozed_until`, nunca encurta uma pausa maior) e avisa quem tem
 *   `finance.manage` e os gestores vinculados ao cliente (notificação na transação; e-mail
 *   `finance-payer-notified` e push com `clientUlid` depois do commit). Não registra recebimento:
 *   a baixa é sempre manual.
 * - `resolveChargeLinkFile(token, fileUlid)`: o arquivo do link (`/pagar/<token>/arquivo/<ulid>`),
 *   só o "visível ao cliente" do próprio título ou da nota emitida que o cobre; o resto é 404.
 *
 * Toda requisição pública passa pelos limites (`chargePageIp` por IP e `chargePagePerLink` pelo hash
 * do token; o "Já paguei" também `chargePayerNoticeIp` e `chargePayerNotice`). O token em claro
 * nunca vai para o log nem para evento (só o ULID do link). Ordem de travas: título → link →
 * evento de cobrança (A.14).
 */

const log = createLogger({ component: 'finance-charge' });

const LINK_ACTOR_LABEL = 'Cliente pelo link';

// ---------------------------------------------------------------------------
// Limites

async function limitOrThrow(
  limit: (typeof RATE_LIMITS)[keyof typeof RATE_LIMITS],
  key: string,
): Promise<void> {
  const state = await consumeRateLimit(limit, key);
  if (state.limited) {
    throw new RateLimitedError(state.retryAfterSeconds, FINANCE_MESSAGES.rateLimited);
  }
}

/** Limites de toda requisição pública da cobrança (antes de qualquer consulta). */
async function throttleChargePage(ip: string, tokenHash: string | null): Promise<void> {
  await limitOrThrow(RATE_LIMITS.chargePageIp, rateLimitIp(ip));
  if (tokenHash !== null) {
    await limitOrThrow(RATE_LIMITS.chargePagePerLink, tokenHash);
  }
}

// ---------------------------------------------------------------------------
// Abrir o link

export type OpenChargeLinkResult =
  | { state: 'not_found' }
  | { state: 'rate_limited'; message: string }
  | { state: 'unavailable'; message: string; agencyName: string; whatsAppUrl: string }
  | {
      state: Exclude<ChargeLinkState, 'unavailable'>;
      /** O texto do estado ("Pago em 08/01/2027. Obrigado!"); em aberto, `null`. */
      message: string | null;
      page: FinanceChargePageData;
    };

/** Os arquivos "visíveis ao cliente" do título e o PDF da nota emitida que o cobre. */
async function visibleFiles(
  db: DbOrTx,
  entry: FinanceEntryRow,
): Promise<Array<{ ulid: string; kind: FinanceFileKind; invoice: boolean }>> {
  const invoiceIds: number[] = [];
  if (entry.invoiceId !== null) {
    const [invoice] = await db
      .select({ id: financeInvoices.id })
      .from(financeInvoices)
      .where(
        and(
          eq(financeInvoices.id, entry.invoiceId),
          eq(financeInvoices.status, FinanceInvoiceStatus.Issued),
          eq(financeInvoices.visibleToClient, true),
        ),
      )
      .limit(1);
    if (invoice !== undefined) {
      invoiceIds.push(invoice.id);
    }
  }
  const rows = await db
    .select({
      ulid: financeFiles.ulid,
      kind: financeFiles.kind,
      invoiceId: financeFiles.invoiceId,
    })
    .from(financeFiles)
    .where(
      and(
        eq(financeFiles.visibleToClient, true),
        or(
          eq(financeFiles.entryId, entry.id),
          invoiceIds.length === 0
            ? undefined
            : and(
                inArray(financeFiles.invoiceId, invoiceIds),
                eq(financeFiles.kind, FinanceFileKind.InvoicePdf),
              ),
        ),
      ),
    )
    .orderBy(asc(financeFiles.id));
  return rows.map((row) => ({ ulid: row.ulid, kind: row.kind, invoice: row.invoiceId !== null }));
}

function boletoOf(
  entry: FinanceEntryRow,
  token: string,
  files: Array<{ ulid: string; kind: FinanceFileKind; invoice: boolean }>,
): FinanceBoletoData | null {
  const file = files.find((item) => item.kind === FinanceFileKind.Boleto && !item.invoice);
  if (entry.boletoUrl === null && entry.boletoLine === null && file === undefined) {
    return null;
  }
  return {
    url: entry.boletoUrl,
    host: entry.boletoUrl === null ? null : boletoHost(entry.boletoUrl),
    line: entry.boletoLine,
    fileUrl: file === undefined ? null : FINANCE_ROUTES.payFile(token, file.ulid),
  };
}

/**
 * `openChargeLink(token)`: o estado e os dados da página. O Pix e o boleto só saem no título em
 * aberto; o pago mostra a data e a nota (se visível); o cancelado, só o aviso.
 */
export async function openChargeLink(token: unknown): Promise<OpenChargeLinkResult> {
  const evidence = await requestEvidence();
  const tokenHash = parsePublicToken(token);
  try {
    await throttleChargePage(evidence.ip, tokenHash);
  } catch (error) {
    if (error instanceof RateLimitedError) {
      return { state: 'rate_limited', message: FINANCE_MESSAGES.rateLimited };
    }
    throw error;
  }
  if (tokenHash === null || typeof token !== 'string') {
    return { state: 'not_found' };
  }
  const found = await findChargeLink(token);
  if (found === null) {
    return { state: 'not_found' };
  }
  const { link, entry, client } = found;
  const now = await dbClock(getDb());
  const invalid = chargeLinkInvalid(link, now);
  const state = chargeLinkState({
    clientArchived: client.deletedAt !== null,
    revoked: invalid.revoked,
    expired: invalid.expired,
    status: entry.status,
  });
  const branding = await getAgencyBranding();
  const code = entry.code ?? '';
  const whatsAppUrl = payerWhatsAppUrl(SITE.whatsapp, code);
  if (state === 'unavailable') {
    return {
      state,
      message: FINANCE_MESSAGES.linkUnavailable,
      agencyName: branding.name,
      whatsAppUrl,
    };
  }
  await countChargeLinkOpen(link, evidence.userAgent, now);
  const today = agencyToday(now);
  const files = state === 'canceled' ? [] : await visibleFiles(getDb(), entry);
  const settings = state === 'open' ? await getFinanceSettings() : null;
  const invoiceFile = files.find((item) => item.invoice);
  const balance = collectibleBalance({
    status: entry.status,
    amountCents: Number(entry.amountCents),
    paidCents: Number(entry.paidCents),
  });
  const page: FinanceChargePageData = {
    state,
    agencyName: branding.name,
    code,
    clientDisplayName: client.name,
    description: entry.description,
    balanceCents: balance ?? 0,
    dueText: publicDueText(entry.dueOn, today),
    paidOnLabel:
      state === 'paid' && entry.paidOn !== null ? formatCalendarDate(entry.paidOn) : null,
    pix:
      settings === null
        ? null
        : chargePixBlock(entry, settings.pix, await agencyReceiverDocument()),
    boleto: state === 'open' ? boletoOf(entry, token, files) : null,
    files: files
      .filter((item) => !item.invoice && item.kind !== FinanceFileKind.Boleto)
      .map((item) => ({
        ulid: item.ulid,
        kindLabel: FinanceFileKind.label(item.kind),
        url: FINANCE_ROUTES.payFile(token, item.ulid),
      })),
    invoicePdfUrl:
      invoiceFile === undefined ? null : FINANCE_ROUTES.payFile(token, invoiceFile.ulid),
    whatsAppUrl,
  };
  return { state, message: chargeLinkStateMessage(state, entry.paidOn), page };
}

// ---------------------------------------------------------------------------
// Arquivo do link

/**
 * O arquivo pedido em `/pagar/<token>/arquivo/<fileUlid>`: o link precisa valer (pago também vale,
 * para a nota), e o arquivo precisa ser "visível ao cliente" e do próprio título (ou o PDF da nota
 * emitida que o cobre). Qualquer outra coisa é 404, sem dizer por quê.
 */
export async function resolveChargeLinkFile(
  token: unknown,
  fileUlid: string,
): Promise<FinanceFileDelivery> {
  const evidence = await requestEvidence();
  const tokenHash = parsePublicToken(token);
  await throttleChargePage(evidence.ip, tokenHash);
  const notFound = new NotFoundError(FINANCE_CORE_MESSAGES.fileNotFound);
  if (tokenHash === null) {
    throw notFound;
  }
  const found = await findChargeLink(token);
  if (found === null) {
    throw notFound;
  }
  const now = await dbClock(getDb());
  const invalid = chargeLinkInvalid(found.link, now);
  const state = chargeLinkState({
    clientArchived: found.client.deletedAt !== null,
    revoked: invalid.revoked,
    expired: invalid.expired,
    status: found.entry.status,
  });
  if (state === 'unavailable' || state === 'canceled') {
    throw notFound;
  }
  const allowed = await visibleFiles(getDb(), found.entry);
  if (!allowed.some((item) => item.ulid === fileUlid)) {
    throw notFound;
  }
  const [file] = await getDb()
    .select()
    .from(financeFiles)
    .where(eq(financeFiles.ulid, fileUlid))
    .limit(1);
  if (file === undefined) {
    throw notFound;
  }
  const info = await getStorage().stat(file.path);
  if (info === null) {
    log.warn({ file: file.ulid }, 'Arquivo do link de cobrança sem o arquivo no disco');
    throw notFound;
  }
  return {
    relativePath: file.path,
    info,
    contentType: file.mimeType,
    filename: file.originalName,
  };
}

// ---------------------------------------------------------------------------
// "Já paguei"

/**
 * Os gestores (papel `gestor`, com `finance.receivables`) vinculados ao cliente, ativos e com o
 * módulo Financeiro (ESPEC-FASE-5, P-D14).
 */
async function clientManagers(db: DbOrTx, clientId: number): Promise<Recipient[]> {
  if (!rolesHavePermission([RoleName.Gestor], WebappPermission.FinanceReceivables)) {
    return [];
  }
  return db
    .select({ id: users.id, name: users.name, email: users.email, type: users.type })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(
      and(
        eq(clientUser.clientId, clientId),
        eq(users.role, RoleName.Gestor),
        eq(users.type, UserType.Agency),
        eq(users.isActive, true),
        isNull(users.deletedAt),
        moduleGrantedSql(users.modules, AppModule.Financeiro),
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
}

/** Quem é avisado do "Já paguei": `finance.manage` + os gestores do cliente, sem repetir. */
export async function payerNoticeRecipients(db: DbOrTx, clientId: number): Promise<Recipient[]> {
  const people = [...(await financeManagers(db)), ...(await clientManagers(db, clientId))];
  const seen = new Set<number>();
  return people.filter((person) => {
    if (seen.has(person.id)) {
      return false;
    }
    seen.add(person.id);
    return true;
  });
}

interface PayerNoticeInput {
  entry: FinanceEntryRow & { clientId: number };
  client: { id: number; ulid: string; name: string };
  link: Pick<FinanceChargeLinkRow, 'id'> | null;
  message: string | null;
  ip: string | null;
  actor: FinanceActor;
  via: 'link' | 'portal';
  now: Date;
}

/** O núcleo do "Já paguei" (na transação, com o título e o link travados). */
async function recordPayerNotice(
  tx: DbOrTx,
  input: PayerNoticeInput,
  outbox: MailOutbox,
): Promise<{ snoozedUntil: string }> {
  const { entry, client } = input;
  await tx.insert(financeCollectionEvents).values({
    entryId: entry.id,
    clientId: entry.clientId,
    kind: FinanceCollectionKind.PayerNotice,
    outcome: FinanceCollectionOutcome.Recorded,
    chargeLinkId: input.link?.id ?? null,
    message: input.message,
    ip: input.ip,
  });
  const today = agencyToday(input.now);
  const proposed = payerSnoozedUntil(today);
  const snoozedUntil =
    entry.remindersSnoozedUntil === null
      ? proposed
      : maxDate(entry.remindersSnoozedUntil, proposed);
  await tx
    .update(financeEntries)
    .set({ remindersSnoozedUntil: snoozedUntil })
    .where(eq(financeEntries.id, entry.id));
  await recordFinanceEvent(tx, {
    entity: FinanceEventEntity.Entry,
    entityUlid: entry.ulid,
    clientUlid: client.ulid,
    event: FinanceEventType.Updated,
    actor: input.actor,
    before: { remindersSnoozedUntil: entry.remindersSnoozedUntil },
    after: { remindersSnoozedUntil: snoozedUntil, payerNotice: true },
  });
  const code = entry.code ?? '';
  const balance =
    collectibleBalance({
      status: entry.status,
      amountCents: Number(entry.amountCents),
      paidCents: Number(entry.paidCents),
    }) ?? 0;
  const entryPath = FINANCE_ROUTES.entry(entry.ulid);
  const entryUrl = new URL(entryPath, getEnv().APP_URL).toString();
  const lead = `${client.name} avisou que pagou a cobrança ${code}.`;
  for (const person of await payerNoticeRecipients(tx, client.id)) {
    await insertNotification(tx, NotificationType.FinancePayerNotified, person.id, {
      entry_ulid: entry.ulid,
      code,
      client_ulid: client.ulid,
      client_name: client.name,
      via: input.via,
      mensagem: lead,
    });
    outbox.add(
      'finance-payer-notified',
      person.email,
      {
        recipientName: person.name,
        clientName: client.name,
        code,
        description: entry.description,
        balanceCents: balance,
        message: input.message,
        via: input.via,
        entryUrl,
        entryUlid: entry.ulid,
      },
      { clientUlid: client.ulid },
    );
    if (await receivesAgencyPush(person.id, tx)) {
      outbox.push(
        person.id,
        {
          title: limitText('Cliente avisou que pagou', PUSH_LIMITS.title),
          body: limitText(lead, PUSH_LIMITS.body),
          url: entryPath,
          tag: `ja-paguei-${entry.ulid}`.slice(0, PUSH_LIMITS.tag),
        },
        { clientUlid: client.ulid },
      );
    }
  }
  return { snoozedUntil };
}

async function flushPayerNotice(outbox: MailOutbox, entryUlid: string): Promise<void> {
  const flushed = await outbox.flush();
  if (flushed.mails.failed > 0 || flushed.pushes.failed > 0) {
    log.warn(
      { entry_ulid: entryUlid, mails: flushed.mails, pushes: flushed.pushes },
      'Cobrança: parte dos avisos do "Já paguei" não entrou na fila (o aviso já foi gravado)',
    );
  }
}

/** O erro de um estado que não aceita "Já paguei" (410 o que deixou de valer; 409 o já pago). */
function payerStateError(state: ChargeLinkState): Error | null {
  switch (state) {
    case 'unavailable':
      return new GoneError(FINANCE_MESSAGES.linkUnavailable);
    case 'canceled':
      return new GoneError(FINANCE_MESSAGES.linkCanceled);
    case 'paid':
      return new ConflictError(CHARGE_MESSAGES.payerAlreadyPaid);
    case 'open':
      return null;
  }
}

/**
 * **Avisar que paguei** pelo link: 3 por hora por link e 20 por hora por IP (429 com o texto da
 * página). Token inexistente → 404; link que não vale → 410; pago → 409.
 */
export async function notifyPayerPaid(
  token: unknown,
  input: unknown,
): Promise<{ message: string }> {
  const evidence = await requestEvidence();
  const tokenHash = parsePublicToken(token);
  await throttleChargePage(evidence.ip, tokenHash);
  await limitOrThrow(RATE_LIMITS.chargePayerNoticeIp, rateLimitIp(evidence.ip));
  if (tokenHash === null) {
    throw new NotFoundError(FINANCE_MESSAGES.linkUnavailable);
  }
  await limitOrThrow(RATE_LIMITS.chargePayerNotice, `link:${tokenHash}`);
  const data = parseInput(financePayerNoticeSchema, input);
  const found = await findChargeLink(token);
  if (found === null) {
    throw new NotFoundError(FINANCE_MESSAGES.linkUnavailable);
  }
  const outbox = new MailOutbox();
  await withTransaction(async (tx) => {
    const entry = await lockEntryById(tx, found.entry.id);
    const link = await lockChargeLink(tx, found.link.id);
    const [client] = await tx
      .select({
        id: clients.id,
        ulid: clients.ulid,
        name: clients.name,
        deletedAt: clients.deletedAt,
      })
      .from(clients)
      .where(eq(clients.id, found.client.id))
      .limit(1);
    if (link === null || client === undefined || entry.clientId === null) {
      throw new NotFoundError(FINANCE_MESSAGES.linkUnavailable);
    }
    const now = await dbClock(tx);
    const invalid = chargeLinkInvalid(link, now);
    const error = payerStateError(
      chargeLinkState({
        clientArchived: client.deletedAt !== null,
        revoked: invalid.revoked,
        expired: invalid.expired,
        status: entry.status,
      }),
    );
    if (error !== null) {
      throw error;
    }
    await recordPayerNotice(
      tx,
      {
        entry: { ...entry, clientId: entry.clientId },
        client,
        link,
        message: data.message,
        ip: evidence.ip,
        actor: { userUlid: null, label: LINK_ACTOR_LABEL, source: FinanceEventSource.Link },
        via: 'link',
        now,
      },
      outbox,
    );
  });
  await flushPayerNotice(outbox, found.entry.ulid);
  return { message: FINANCE_MESSAGES.payerNotified };
}

/** Pago → 409 ("já foi confirmado"); cancelado → 410 (o texto do link cancelado). */
function assertPortalPayable(entry: FinanceEntryRow): void {
  if (entry.status === FinanceEntryStatus.Paid) {
    throw new ConflictError(CHARGE_MESSAGES.payerAlreadyPaid);
  }
  if (entry.status === FinanceEntryStatus.Canceled) {
    throw new GoneError(FINANCE_MESSAGES.linkCanceled);
  }
}

const portalPayerNoticeSchema = financePayerNoticeSchema.extend({
  entryUlid: z.string(FINANCE_MESSAGES.staleForm).trim().min(1, FINANCE_MESSAGES.staleForm),
});

/**
 * "Já paguei" no portal (`/portal/pagamentos/<ulid>`, só client_admin com `finance.portal`): a
 * policy decide quem vê (403); o título precisa estar em aberto (pago → 409, cancelado → 410),
 * conferido de novo com o título travado. 3 por hora por título e pessoa.
 */
export async function notifyPayerPaidInPortal(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const user = requireContextUser(ctx);
  const data = parseInput(portalPayerNoticeSchema, input);
  const found = await findEntryByUlid(data.entryUlid);
  assertCan(ctx, financeEntryPolicy, 'view', entryRecordOf(found));
  assertPortalPayable(found);
  await limitOrThrow(RATE_LIMITS.chargePayerNotice, `portal:${found.ulid}:${user.ulid}`);
  const outbox = new MailOutbox();
  await withTransaction(async (tx) => {
    const entry = await lockEntryById(tx, found.id);
    // Relido com o título travado: pago ou cancelado entre a leitura e a trava.
    assertPortalPayable(entry);
    assertCan(ctx, financeEntryPolicy, 'payInPortal', entryRecordOf(entry));
    if (entry.clientId === null) {
      throw new NotFoundError(FINANCE_CORE_MESSAGES.entryNotFound);
    }
    const [client] = await tx
      .select({ id: clients.id, ulid: clients.ulid, name: clients.name })
      .from(clients)
      .where(eq(clients.id, entry.clientId))
      .limit(1);
    if (client === undefined) {
      throw new NotFoundError(FINANCE_CORE_MESSAGES.entryNotFound);
    }
    await recordPayerNotice(
      tx,
      {
        entry: { ...entry, clientId: entry.clientId },
        client,
        link: null,
        message: data.message,
        // O IP só fica no "Já paguei" pelo link (quem avisa pelo portal está identificado).
        ip: null,
        actor: financeActor(ctx, FinanceEventSource.Portal),
        via: 'portal',
        now: await dbClock(tx),
      },
      outbox,
    );
  });
  await flushPayerNotice(outbox, found.ulid);
  return { message: FINANCE_MESSAGES.payerNotified };
}
