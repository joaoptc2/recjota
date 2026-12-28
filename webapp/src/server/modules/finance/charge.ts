import 'server-only';
import { eq } from 'drizzle-orm';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { agencyCollectsFinanceEntry } from '@/server/authz/policies/finance-entry';
import { FORBIDDEN_MESSAGE } from '@/server/authz/policy';
import { type DbOrTx, withTransaction } from '@/server/db/client';
import {
  clients,
  financeClientProfiles,
  financeCollectionEvents,
  financeEntries,
} from '@/server/db/schema';
import {
  ConflictError,
  ForbiddenError,
  RateLimitedError,
  ServiceUnavailableError,
  ValidationError,
} from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { createLogger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import {
  FinanceChargeChannel,
  FinanceChargeLinkRevokedReason,
  FinanceCollectionKind,
  FinanceCollectionOutcome,
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventType,
} from '@/shared/enums';
import { agencyToday } from '@/shared/rules/agency-time';
import {
  chargeLinkExpiresOn,
  chargeWhatsAppUrl,
  collectibleBalance,
  FINANCE_MESSAGES,
} from '@/shared/rules/finance';
import { CHARGE_MESSAGES, pauseUntilProblem } from '@/shared/rules/finance-charge';
import {
  financeChargeEntrySchema,
  financeCollectionNoteSchema,
  financePauseRemindersSchema,
} from '@/shared/schemas/finance';
import {
  chargePixBlock,
  type IssuedChargeLink,
  insertChargeLink,
  revokeValidChargeLinks,
} from './charge-links';
import { financeActor, recordFinanceEvent } from './events';
import { entryRecordOf, type FinanceEntryRow, findEntryByUlid, lockEntryById } from './records';
import { getFinanceSettings } from './settings';
import { assertSeesEntry, clientUlidOf } from './shared';

/**
 * Cobrança pela agência (ESPEC-FASES-2-4, H.2.3, H.5 e H.7, folha **Cobrar**; passo F4-6): **Cobrar
 * no WhatsApp**, **Enviar por e-mail**, **Copiar link**, **Copiar código Pix para colar no
 * WhatsApp**, **Registrar contato**, **Pausar lembretes** (e retomar) e **Revogar links**.
 *
 * Quem cobra: `finance.receivables` no cliente do título (owner e admin em todos, o gestor nos
 * vinculados; `agencyCollectsFinanceEntry`). Na ordem: vê o título (403) → cobra o cliente (403) →
 * o título está em aberto (409 "não está mais em aberto"; registrar contato vale em qualquer
 * situação). Cada envio gera um link novo (`charge-links.ts`) e grava o registro no histórico de
 * cobrança (`finance_collection_events`) na mesma transação, com o título travado (`FOR UPDATE`) —
 * a ordem global é título → link → evento de cobrança → cliente.
 *
 * O link (com o token) só sai no retorno do caso de uso, para a tela abrir o WhatsApp ou copiar; o
 * código Pix só sai do **Copiar código Pix**. Nenhum dos dois vai para log, evento ou histórico.
 * O texto do WhatsApp leva o link, nunca o código Pix (A.10).
 *
 * As pausas mexem só em `reminders_paused` e `reminders_snoozed_until`, colunas que o trigger do
 * `lock_version` ignora: quem está editando o título não leva 409 por causa delas.
 */

const log = createLogger({ component: 'finance-charge' });

type CollectibleEntry = FinanceEntryRow & { clientId: number };

/** Vê e cobra o título (403 com o texto padrão nos dois casos). */
function assertCollects(
  ctx: RequestContext,
  entry: FinanceEntryRow,
): asserts entry is CollectibleEntry {
  assertSeesEntry(ctx, entry);
  if (!agencyCollectsFinanceEntry(ctx, entryRecordOf(entry)) || entry.clientId === null) {
    throw new ForbiddenError(FORBIDDEN_MESSAGE, { details: { action: 'collect' } });
  }
}

function assertOpen(entry: FinanceEntryRow): void {
  if (entry.status !== FinanceEntryStatus.Open) {
    throw new ConflictError(CHARGE_MESSAGES.notOpen);
  }
}

/** Carrega sem trava e confere quem cobra (antes da transação: 403 sem abrir transação). */
async function loadCollectible(ctx: RequestContext, entryUlid: string): Promise<CollectibleEntry> {
  const entry = await findEntryByUlid(entryUlid);
  assertCollects(ctx, entry);
  return entry;
}

/** Relê com trava e confere de novo (o título pode ter mudado entre a leitura e a trava). */
async function lockCollectible(
  ctx: RequestContext,
  tx: DbOrTx,
  id: number,
  options: { requireOpen: boolean },
): Promise<CollectibleEntry> {
  const entry = await lockEntryById(tx, id);
  assertCollects(ctx, entry);
  if (options.requireOpen) {
    assertOpen(entry);
  }
  return entry;
}

interface ChargeProfile {
  clientName: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
}

async function chargeProfileOf(db: DbOrTx, clientId: number): Promise<ChargeProfile> {
  const [row] = await db
    .select({
      clientName: clients.name,
      contactName: financeClientProfiles.contactName,
      contactEmail: financeClientProfiles.contactEmail,
      contactPhone: financeClientProfiles.contactPhone,
    })
    .from(clients)
    .leftJoin(financeClientProfiles, eq(financeClientProfiles.clientId, clients.id))
    .where(eq(clients.id, clientId))
    .limit(1);
  return row ?? { clientName: '', contactName: null, contactEmail: null, contactPhone: null };
}

function balanceOf(entry: FinanceEntryRow): number {
  return (
    collectibleBalance({
      status: entry.status,
      amountCents: Number(entry.amountCents),
      paidCents: Number(entry.paidCents),
    }) ?? 0
  );
}

/** Emite o link, grava o registro do histórico e devolve o link e o registro (na transação). */
async function issueWithRecord(
  ctx: RequestContext,
  tx: DbOrTx,
  entry: CollectibleEntry,
  channel: FinanceChargeChannel,
  record: { kind: FinanceCollectionKind; outcome: FinanceCollectionOutcome },
): Promise<{ issued: IssuedChargeLink; now: Date; eventId: number }> {
  const actor = requireContextUser(ctx);
  const [client] = await tx
    .select({ deletedAt: clients.deletedAt })
    .from(clients)
    .where(eq(clients.id, entry.clientId))
    .limit(1);
  if (client === undefined || client.deletedAt !== null) {
    // Cliente arquivado: a página do link diria "indisponível" (H.2.5); não emite.
    throw new ConflictError(CHARGE_MESSAGES.clientArchived);
  }
  const now = await dbClock(tx);
  const issued = await insertChargeLink(tx, { entry, channel, createdBy: actor.id, now });
  const [event] = await tx
    .insert(financeCollectionEvents)
    .values({
      entryId: entry.id,
      clientId: entry.clientId,
      kind: record.kind,
      outcome: record.outcome,
      chargeLinkId: issued.link.id,
      actorId: actor.id,
    })
    .returning({ id: financeCollectionEvents.id });
  if (event === undefined) {
    throw new Error('O registro de cobrança não foi gravado.');
  }
  return { issued, now, eventId: event.id };
}

export interface CopiedChargeLink {
  url: string;
  linkUlid: string;
  /** Último dia em que o link abre. */
  expiresOn: string;
  message: string;
}

/**
 * **Copiar link** (`issueChargeLink`): link novo (canal `copy`) e o registro "Link copiado" no
 * histórico. O token só existe no retorno.
 */
export async function issueChargeLink(
  ctx: RequestContext,
  input: unknown,
): Promise<CopiedChargeLink> {
  const data = parseInput(financeChargeEntrySchema, input);
  const found = await loadCollectible(ctx, data.entryUlid);
  return withTransaction(async (tx) => {
    const entry = await lockCollectible(ctx, tx, found.id, { requireOpen: true });
    const { issued, now } = await issueWithRecord(ctx, tx, entry, FinanceChargeChannel.Copy, {
      kind: FinanceCollectionKind.LinkCopied,
      outcome: FinanceCollectionOutcome.Recorded,
    });
    return {
      url: issued.url,
      linkUlid: issued.link.ulid,
      expiresOn: chargeLinkExpiresOn(entry.dueOn, agencyToday(now)),
      message: CHARGE_MESSAGES.linkCopied,
    };
  });
}

export interface ChargeWhatsApp {
  /** `https://wa.me/<telefone do contato>?text=…` com o texto e o link novo. */
  whatsAppUrl: string;
  url: string;
  linkUlid: string;
  /** O contato de cobrança tem telefone? Sem ele, o WhatsApp abre a escolha do contato. */
  hasPhone: boolean;
}

/**
 * **Cobrar no WhatsApp**: link novo (canal `whatsapp`), registro "Cobrança no WhatsApp" e o
 * endereço do `wa.me` com o texto de H.7 (saudação com o primeiro nome do contato, descrição, saldo,
 * vencimento, link e a agência). O código Pix vai separado (**Copiar código Pix**).
 */
export async function chargeWhatsApp(ctx: RequestContext, input: unknown): Promise<ChargeWhatsApp> {
  const data = parseInput(financeChargeEntrySchema, input);
  const found = await loadCollectible(ctx, data.entryUlid);
  const branding = await getAgencyBranding();
  return withTransaction(async (tx) => {
    const entry = await lockCollectible(ctx, tx, found.id, { requireOpen: true });
    const profile = await chargeProfileOf(tx, entry.clientId);
    const { issued } = await issueWithRecord(ctx, tx, entry, FinanceChargeChannel.Whatsapp, {
      kind: FinanceCollectionKind.Whatsapp,
      outcome: FinanceCollectionOutcome.Recorded,
    });
    return {
      whatsAppUrl: chargeWhatsAppUrl(profile.contactPhone, {
        name: profile.contactName,
        description: entry.description,
        amountCents: balanceOf(entry),
        dueOn: entry.dueOn,
        url: issued.url,
        agencyName: branding.name,
      }),
      url: issued.url,
      linkUlid: issued.link.ulid,
      hasPhone: (profile.contactPhone ?? '') !== '',
    };
  });
}

/**
 * **Copiar código Pix para colar no WhatsApp**: o código copia e cola com o saldo de agora (sem
 * gravar nada: o código não vai para o histórico). Sem chave Pix configurada → 422 com o caminho.
 */
export async function copyChargePix(
  ctx: RequestContext,
  input: unknown,
): Promise<{ brcode: string; amountCents: number; message: string }> {
  const data = parseInput(financeChargeEntrySchema, input);
  const entry = await loadCollectible(ctx, data.entryUlid);
  assertOpen(entry);
  const settings = await getFinanceSettings();
  // Só o código copia e cola sai daqui: a conferência do recebedor fica na página do link.
  const block = chargePixBlock(entry, settings.pix, null);
  if (block === null) {
    throw new ValidationError({ _form: [CHARGE_MESSAGES.noPixKey] }, CHARGE_MESSAGES.noPixKey);
  }
  return {
    brcode: block.brcode,
    amountCents: block.amountCents,
    message: CHARGE_MESSAGES.pixCopiedForWhatsApp,
  };
}

/**
 * **Enviar por e-mail**: para o e-mail do contato de cobrança, com um link novo (canal `email`) e o
 * registro "Cobrança por e-mail" (`queued`). No máximo 10 por hora por título. O e-mail
 * `finance-charge` sai depois do commit; se a fila recusar, o registro vira `not_queued`, o link
 * (que ninguém recebeu) é revogado e a tela diz que nada foi enviado (503).
 */
export async function sendChargeEmail(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; linkUlid: string }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeChargeEntrySchema, input);
  const found = await loadCollectible(ctx, data.entryUlid);
  assertOpen(found);
  const limit = await consumeRateLimit(RATE_LIMITS.chargeEmail, `entry:${found.ulid}`);
  if (limit.limited) {
    throw new RateLimitedError(limit.retryAfterSeconds);
  }
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const entry = await lockCollectible(ctx, tx, found.id, { requireOpen: true });
    const profile = await chargeProfileOf(tx, entry.clientId);
    if (profile.contactEmail === null || profile.contactEmail.trim() === '') {
      throw new ValidationError({ _form: [CHARGE_MESSAGES.noEmail] }, CHARGE_MESSAGES.noEmail);
    }
    const { issued, now, eventId } = await issueWithRecord(
      ctx,
      tx,
      entry,
      FinanceChargeChannel.Email,
      { kind: FinanceCollectionKind.ManualEmail, outcome: FinanceCollectionOutcome.Queued },
    );
    const clientUlid = await clientUlidOf(tx, entry.clientId);
    outbox.add(
      'finance-charge',
      profile.contactEmail,
      {
        recipientName: profile.contactName,
        clientName: profile.clientName,
        code: entry.code ?? '',
        description: entry.description,
        balanceCents: balanceOf(entry),
        dueOn: entry.dueOn,
        linkExpiresOn: chargeLinkExpiresOn(entry.dueOn, agencyToday(now)),
        payUrl: issued.url,
        entryUlid: entry.ulid,
        linkUlid: issued.link.ulid,
      },
      { clientUlid },
    );
    return { email: profile.contactEmail, entry, link: issued.link, eventId };
  });
  const flushed = await outbox.flush();
  if (flushed.mails.queued === 0) {
    await withTransaction(async (tx) => {
      const now = await dbClock(tx);
      await lockEntryById(tx, result.entry.id);
      await revokeValidChargeLinks(tx, {
        entryId: result.entry.id,
        linkId: result.link.id,
        reason: FinanceChargeLinkRevokedReason.Manual,
        revokedBy: actor.id,
        now,
      });
      await tx
        .update(financeCollectionEvents)
        .set({ outcome: FinanceCollectionOutcome.NotQueued })
        .where(eq(financeCollectionEvents.id, result.eventId));
    });
    log.warn(
      { entry_ulid: result.entry.ulid, link_ulid: result.link.ulid },
      'Cobrança por e-mail não entrou na fila; o link foi revogado',
    );
    throw new ServiceUnavailableError(CHARGE_MESSAGES.mailNotQueued);
  }
  return { message: FINANCE_MESSAGES.chargeSent(result.email), linkUlid: result.link.ulid };
}

/** **Registrar contato**: nota livre no histórico de cobrança (vale em qualquer situação). */
export async function recordCollectionNote(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeCollectionNoteSchema, input);
  const found = await loadCollectible(ctx, data.entryUlid);
  await withTransaction(async (tx) => {
    const entry = await lockCollectible(ctx, tx, found.id, { requireOpen: false });
    await tx.insert(financeCollectionEvents).values({
      entryId: entry.id,
      clientId: entry.clientId,
      kind: FinanceCollectionKind.Note,
      outcome: FinanceCollectionOutcome.Recorded,
      actorId: actor.id,
      message: data.message,
    });
  });
  return { message: CHARGE_MESSAGES.noteRecorded };
}

async function setReminderPause(
  ctx: RequestContext,
  entryUlid: string,
  next: (today: string) => { remindersPaused: boolean; remindersSnoozedUntil: string | null },
): Promise<{ entry: FinanceEntryRow; paused: boolean; until: string | null }> {
  requireContextUser(ctx);
  const found = await loadCollectible(ctx, entryUlid);
  return withTransaction(async (tx) => {
    const entry = await lockCollectible(ctx, tx, found.id, { requireOpen: true });
    const today = agencyToday(await dbClock(tx));
    const values = next(today);
    const [updated] = await tx
      .update(financeEntries)
      // Só as colunas da régua (o trigger do `lock_version` as ignora); quem pausou vai no evento.
      .set(values)
      .where(eq(financeEntries.id, entry.id))
      .returning();
    if (updated === undefined) {
      throw new Error('Não foi possível atualizar o título.');
    }
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Entry,
      entityUlid: entry.ulid,
      clientUlid: await clientUlidOf(tx, entry.clientId),
      event: FinanceEventType.Updated,
      actor: financeActor(ctx),
      before: {
        remindersPaused: entry.remindersPaused,
        remindersSnoozedUntil: entry.remindersSnoozedUntil,
      },
      after: values,
    });
    return {
      entry: updated,
      paused: values.remindersPaused || values.remindersSnoozedUntil !== null,
      until: values.remindersSnoozedUntil,
    };
  });
}

/**
 * **Pausar lembretes**: até uma data (inclusive; os lembretes voltam no dia seguinte) ou sem prazo
 * (até alguém retomar). Data no passado → 422. Só o título em aberto.
 */
export async function pauseReminders(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; until: string | null }> {
  const data = parseInput(financePauseRemindersSchema, input);
  const result = await setReminderPause(ctx, data.entryUlid, (today) => {
    const problem = pauseUntilProblem(data.until, today);
    if (problem !== null) {
      throw ValidationError.field('until', problem);
    }
    return data.until === null
      ? { remindersPaused: true, remindersSnoozedUntil: null }
      : { remindersPaused: false, remindersSnoozedUntil: data.until };
  });
  return { message: CHARGE_MESSAGES.remindersPaused(result.until), until: result.until };
}

/** Retomar os lembretes (tira a pausa sem prazo e a pausa por data, inclusive a do "Já paguei"). */
export async function resumeReminders(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const data = parseInput(financeChargeEntrySchema, input);
  await setReminderPause(ctx, data.entryUlid, () => ({
    remindersPaused: false,
    remindersSnoozedUntil: null,
  }));
  return { message: CHARGE_MESSAGES.remindersResumed };
}

/**
 * **Revogar links**: desativa todos os links de cobrança válidos do título (motivo `manual`). Quem
 * abrir um deles vê "Este link de cobrança não vale mais". Vale em qualquer situação do título.
 */
export async function revokeChargeLinks(
  ctx: RequestContext,
  input: unknown,
): Promise<{ revoked: number; message: string }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeChargeEntrySchema, input);
  const found = await loadCollectible(ctx, data.entryUlid);
  const revoked = await withTransaction(async (tx) => {
    const entry = await lockCollectible(ctx, tx, found.id, { requireOpen: false });
    return revokeValidChargeLinks(tx, {
      entryId: entry.id,
      reason: FinanceChargeLinkRevokedReason.Manual,
      revokedBy: actor.id,
      now: await dbClock(tx),
    });
  });
  return { revoked, message: CHARGE_MESSAGES.linksRevoked(revoked) };
}
