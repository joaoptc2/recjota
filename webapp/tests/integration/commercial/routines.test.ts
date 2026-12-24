import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  commercialEvents,
  commercialLinks,
  commercialOtpChallenges,
  contracts,
  quotes,
  quoteVersions,
  systemHeartbeats,
} from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { ForbiddenError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { retryCommercialPdfs } from '@/server/modules/commercial/actions/retry-commercial-pdfs';
import { readCommercialHealth } from '@/server/modules/commercial/health';
import { openQuoteLink, requestAcceptanceCode } from '@/server/modules/commercial/public-quote';
import { runCommercialReminders, runExpireQuotes } from '@/server/modules/commercial/routines';
import { writeRestoreList } from '@/server/modules/publishing/restore-list';
import { pruneCommercialOtpChallenges } from '@/server/modules/system/retention';
import {
  CommercialEventType,
  CommercialLinkRevokedReason,
  CommercialPdfStatus,
  QuoteStatus,
  RoleName,
} from '@/shared/enums';
import {
  EXPIRE_QUOTES_HEARTBEAT_NAME as EXPIRE_QUOTES_HEARTBEAT,
  REMIND_COMMERCIAL_HEARTBEAT_NAME as REMIND_COMMERCIAL_HEARTBEAT,
} from '@/shared/rules/commercial/routines';
import { contextFor } from '../../helpers/auth';
import { contractWorld, sentContract, signAsAgency } from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import {
  ANA,
  forceVersionExpiresAt,
  pjCodeInput,
  quoteWorld,
  sentQuote,
} from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Rotinas do comercial (ESPEC-FASES-2-4, A.11, G.7 e G.8; passo C8): `expirar-orcamentos` vence o
 * orçamento enviado sem resposta, `lembrar-comercial` manda os lembretes (3 dias antes e no último
 * dia; contrato 3 e 7 dias depois da vez do contratante) reemitindo o link, as duas param com a
 * lista do `posts:before-restore` e gravam o batimento; a limpeza apaga os desafios de código com
 * mais de 30 dias; a Saúde conta os PDFs com falha ou presos e devolve à fila.
 */

setupTemporaryStorage('rj-comercial-rotinas-');

const DAY_MS = 24 * 60 * 60 * 1000;

/** A data de hoje no fuso da agência (Recife, UTC−3 o ano todo). */
function recifeToday(): string {
  return new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Um instante dado na hora de Recife. */
function recife(date: string, time: string): Date {
  return new Date(`${date}T${time}-03:00`);
}

async function heartbeatNames(): Promise<string[]> {
  const rows = await getDb().select({ name: systemHeartbeats.name }).from(systemHeartbeats);
  return rows.map((row) => row.name).sort();
}

async function quoteRow(quoteId: number) {
  const [row] = await getDb().select().from(quotes).where(eq(quotes.id, quoteId));
  if (row === undefined) throw new Error('orçamento sumiu');
  return row;
}

async function linksOfQuote(quoteId: number) {
  return getDb().select().from(commercialLinks).where(eq(commercialLinks.quoteId, quoteId));
}

async function pendingRestoreList() {
  await writeRestoreList({
    format: 1,
    point: 'instant:2027-01-04T08:00:00.000Z',
    pointLabel: '2027-01-04 08:00 UTC',
    desde: '2027-01-04 08:00',
    createdAt: '2027-01-04T09:00:00.000Z',
    published: [],
    changed: [],
    erasedClients: [],
    revoked: {
      approvalLinks: [],
      invitations: [],
      acceptedInvitations: [],
      instagramAccounts: [],
      cloudConnections: [],
      people: [],
      memberships: [],
      roleChanges: [],
      galleryLinks: [],
      closedGalleries: [],
    },
    appliedAt: null,
  });
}

describe('rotinas do comercial', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  it('expirar-orcamentos vence o enviado sem resposta (evento do sistema, links continuam só para leitura), grava o batimento e não repete', async () => {
    const world = await quoteWorld();
    const { quote } = await sentQuote(world);
    const now = new Date(Date.now() + 60_000);
    await getDb()
      .update(quotes)
      .set({ expiresAt: new Date(now.getTime() - 60_000) })
      .where(eq(quotes.id, quote.id));

    const first = await runExpireQuotes({ logger, now });
    expect(first).toMatchObject({ ran: true, expired: 1, failed: 0 });
    const expired = await quoteRow(quote.id);
    expect(expired.status).toBe(QuoteStatus.Expired);
    const events = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.type, CommercialEventType.QuoteExpired));
    expect(events).toHaveLength(1);
    const links = await linksOfQuote(quote.id);
    expect(links.filter((link) => link.revokedAt === null)).toHaveLength(1);
    expect(await heartbeatNames()).toContain(EXPIRE_QUOTES_HEARTBEAT);

    const again = await runExpireQuotes({ logger, now });
    expect(again).toMatchObject({ ran: true, expired: 0 });
  });

  it('expirar-orcamentos não mexe no que ainda está no prazo', async () => {
    const world = await quoteWorld();
    const { quote } = await sentQuote(world);
    const result = await runExpireQuotes({ logger, now: new Date() });
    expect(result).toMatchObject({ ran: true, expired: 0 });
    expect((await quoteRow(quote.id)).status).toBe(QuoteStatus.Sent);
  });

  it('lembrar-comercial: 3 dias antes e no último dia, reemitindo o link (o anterior do mesmo e-mail é revogado como "reemitido"); a mesma passada de novo não manda outro', async () => {
    const world = await quoteWorld();
    const { quote, version } = await sentQuote(world);
    const day = addDays(recifeToday(), 1);
    await forceVersionExpiresAt(version.id, recife(addDays(day, 3), '23:59:59'));

    const first = await runCommercialReminders({ logger, now: recife(day, '09:30:00') });
    expect(first).toMatchObject({ ran: true, quoteReminders: 1, linksIssued: 1, failed: 0 });
    expect((await quoteRow(quote.id)).reminderStage).toBe(1);
    const links = await linksOfQuote(quote.id);
    expect(links).toHaveLength(2);
    expect(links.filter((link) => link.revokedAt === null)).toHaveLength(1);
    expect(links.find((link) => link.revokedAt !== null)?.revokedReason).toBe(
      CommercialLinkRevokedReason.Reissued,
    );
    const reminders = () => mailsTo(ANA.email).filter((mail) => mail.template === 'quote-expiring');
    expect(reminders()).toHaveLength(1);
    expect(`${reminders()[0]?.subject} ${reminders()[0]?.text}`).toContain('Faltam 3 dias');
    expect(await heartbeatNames()).toContain(REMIND_COMMERCIAL_HEARTBEAT);

    const again = await runCommercialReminders({ logger, now: recife(day, '10:30:00') });
    expect(again).toMatchObject({ ran: true, quoteReminders: 0 });
    expect(reminders()).toHaveLength(1);

    const lastDay = await runCommercialReminders({
      logger,
      now: recife(addDays(day, 3), '09:30:00'),
    });
    expect(lastDay).toMatchObject({ ran: true, quoteReminders: 1 });
    expect((await quoteRow(quote.id)).reminderStage).toBe(2);
    expect(reminders()).toHaveLength(2);
    expect(`${reminders()[1]?.subject} ${reminders()[1]?.text}`).toContain('último dia');
    const issued = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.type, CommercialEventType.QuoteLinkIssued));
    expect(issued.length).toBeGreaterThanOrEqual(3);
  });

  it('lembrar-comercial: o contrato na vez do contratante recebe o lembrete 3 dias depois (link novo, estágio 1)', async () => {
    const world = await contractWorld();
    const contract = await sentContract(world);
    await signAsAgency(world, contract.contractUlid);
    const before = mailsTo(ANA.email).length;

    const result = await runCommercialReminders({
      logger,
      now: recife(addDays(recifeToday(), 3), '09:30:00'),
    });
    expect(result).toMatchObject({ ran: true, contractReminders: 1, failed: 0 });
    const [row] = await getDb()
      .select()
      .from(contracts)
      .where(eq(contracts.ulid, contract.contractUlid));
    expect(row?.reminderStage).toBe(1);
    expect(mailsTo(ANA.email).length).toBeGreaterThan(before);
  });

  it('com a lista do posts:before-restore pendente, as duas rotinas param sem mexer em nada', async () => {
    const world = await quoteWorld();
    const { quote } = await sentQuote(world);
    await getDb()
      .update(quotes)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(quotes.id, quote.id));
    await pendingRestoreList();

    expect(await runExpireQuotes({ logger })).toEqual({ ran: false, suspended: 'pending' });
    expect(await runCommercialReminders({ logger })).toEqual({
      ran: false,
      suspended: 'pending',
    });
    expect((await quoteRow(quote.id)).status).toBe(QuoteStatus.Sent);
    expect(await heartbeatNames()).not.toContain(EXPIRE_QUOTES_HEARTBEAT);
  });

  it('a limpeza apaga os desafios de código com mais de 30 dias e mantém os recentes', async () => {
    const world = await quoteWorld();
    const { tokens } = await sentQuote(world);
    const token = tokens[0] as string;
    const opened = await openQuoteLink(token);
    if (opened.state !== 'open') throw new Error('link deveria abrir');
    await requestAcceptanceCode(token, pjCodeInput(opened.view.contentSha256));
    const now = new Date();
    const [challenge] = await getDb().select().from(commercialOtpChallenges);
    if (challenge === undefined) throw new Error('sem desafio');

    expect((await pruneCommercialOtpChallenges(now)).deleted).toBe(0);
    await getDb()
      .update(commercialOtpChallenges)
      .set({ createdAt: new Date(now.getTime() - 31 * DAY_MS) })
      .where(eq(commercialOtpChallenges.id, challenge.id));
    const pruned = await pruneCommercialOtpChallenges(now);
    expect(pruned).toMatchObject({ deleted: 1, complete: true });
    expect(await getDb().select().from(commercialOtpChallenges)).toEqual([]);
  });

  it('Saúde: conta PDFs com falha e presos; "Gerar PDF de novo" devolve à fila (só owner/admin)', async () => {
    const world = await quoteWorld();
    const { version } = await sentQuote(world);
    const later = new Date(Date.now() + 11 * 60_000);

    const stuck = await readCommercialHealth(later);
    expect(stuck.stuckPdfs).toBeGreaterThanOrEqual(1);
    expect(stuck.expireLastRunAt).toBeNull();

    await getDb()
      .update(quoteVersions)
      .set({ pdfStatus: CommercialPdfStatus.Failed })
      .where(eq(quoteVersions.id, version.id));
    const failed = await readCommercialHealth(later);
    expect(failed.failedPdfs).toBe(1);

    const gestor = await createUser({ role: RoleName.Gestor });
    await expect(retryCommercialPdfs(await contextFor(gestor), later)).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    const retried = await retryCommercialPdfs(world.ownerCtx, later);
    expect(retried.queued).toBeGreaterThanOrEqual(1);
    const [row] = await getDb()
      .select()
      .from(quoteVersions)
      .where(and(eq(quoteVersions.id, version.id), isNull(quoteVersions.pdfPath)));
    expect(row?.pdfStatus).toBe(CommercialPdfStatus.Pending);
    expect((await readCommercialHealth(later)).failedPdfs).toBe(0);
  });
});
