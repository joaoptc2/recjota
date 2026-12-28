import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  financeCollectionEvents,
  financeEntries,
  financeEvents,
  NotificationType,
  notifications,
} from '@/server/db/schema';
import {
  ConflictError,
  ForbiddenError,
  GoneError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';
import { notifyPayerPaid, notifyPayerPaidInPortal } from '@/server/modules/finance/charge-public';
import { RoleName } from '@/shared/enums';
import { addCalendarDays } from '@/shared/rules/agency-time';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { CHARGE_MESSAGES } from '@/shared/rules/finance-charge';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceChargeLink,
  createFinancePayment,
  reloadFinanceEntry,
} from '../../helpers/finance';
import { chargeWorld } from '../../helpers/finance-charge';
import { expectRejects, recifeToday } from '../../helpers/finance-core';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * "Já paguei" (ESPEC-FASES-2-4, H.2.5, H.2.6 e H.8; passo F4-6), contra o banco real: pelo link e
 * pelo portal grava o aviso no histórico de cobrança, pausa a régua por 3 dias (sem encurtar uma
 * pausa maior) e avisa quem tem `finance.manage` e os gestores vinculados ao cliente — nunca
 * registra recebimento. Limites, estados (410/409) e isolamento do portal.
 */

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest({
    headers: { 'x-forwarded-for': '203.0.113.10', 'user-agent': 'Mozilla/5.0 (Android 14)' },
  });
});

async function payerNotices(entryId: number) {
  return getDb()
    .select()
    .from(financeCollectionEvents)
    .where(
      and(
        eq(financeCollectionEvents.entryId, entryId),
        eq(financeCollectionEvents.kind, 'payer_notice'),
      ),
    );
}

async function noticesFor(userId: number) {
  return getDb()
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.notifiableId, userId),
        eq(notifications.type, NotificationType.FinancePayerNotified),
      ),
    );
}

describe('"Já paguei" pelo link', () => {
  it('grava o aviso (recado e IP), pausa a régua por 3 dias e avisa finance.manage e o gestor do cliente', async () => {
    const world = await chargeWorld();
    const admin = await createUser({ role: RoleName.Admin, name: 'Bia Admin' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [world.client] });
    const otherGestor = await createUser({
      role: RoleName.Gestor,
      clients: [await createClient()],
    });
    const criador = await createUser({ role: RoleName.Criador, clients: [world.client] });
    const { link, token } = await createFinanceChargeLink({ entry: world.entry });

    const result = await notifyPayerPaid(token, { message: 'Paguei hoje às 10h pelo app.' });
    expect(result.message).toBe(FINANCE_MESSAGES.payerNotified);

    const [notice] = await payerNotices(world.entry.id);
    expect(notice).toMatchObject({
      outcome: 'recorded',
      message: 'Paguei hoje às 10h pelo app.',
      ip: '203.0.113.10',
      chargeLinkId: link.id,
      actorId: null,
    });
    const entry = await reloadFinanceEntry(world.entry.id);
    expect(entry.remindersSnoozedUntil).toBe(addCalendarDays(recifeToday(), 3));
    // Não registra recebimento: a baixa é sempre manual.
    expect([entry.status, entry.paidCents]).toEqual(['open', 0]);
    expect(entry.lockVersion).toBe(world.entry.lockVersion);

    const [event] = await getDb()
      .select()
      .from(financeEvents)
      .where(eq(financeEvents.entityUlid, world.entry.ulid));
    expect(event).toMatchObject({
      event: 'updated',
      actorLabel: 'Cliente pelo link',
      source: 'link',
    });
    expect(event?.after).toMatchObject({ payerNotice: true });
    expect(JSON.stringify(event)).not.toContain(token);

    for (const person of [world.owner, admin, gestor]) {
      const [row] = await noticesFor(person.id);
      expect(row?.data).toMatchObject({
        entry_ulid: world.entry.ulid,
        client_ulid: world.client.ulid,
        via: 'link',
      });
      const [mail] = mailsTo(person.email);
      expect(mail?.subject).toBe(`Clínica Sorriso avisou que pagou a cobrança ${world.entry.code}`);
      expect(mail?.text).toContain('Paguei hoje às 10h pelo app.');
      expect(mail?.text).not.toContain(token);
    }
    for (const person of [otherGestor, criador]) {
      expect(await noticesFor(person.id)).toEqual([]);
      expect(mailsTo(person.email)).toEqual([]);
    }
  });

  it('pausa maior já marcada não é encurtada; sem recado também vale', async () => {
    const world = await chargeWorld({ entry: { remindersSnoozedUntil: '2027-06-30' } });
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    await notifyPayerPaid(token, {});
    expect((await reloadFinanceEntry(world.entry.id)).remindersSnoozedUntil).toBe('2027-06-30');
    const [notice] = await payerNotices(world.entry.id);
    expect(notice?.message).toBeNull();
  });

  it('no máximo 3 avisos por hora por link (o 4º é 429 com o texto da página)', async () => {
    const world = await chargeWorld();
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    for (let i = 0; i < 3; i += 1) {
      await notifyPayerPaid(token, {});
    }
    const error = await expectRejects(notifyPayerPaid(token, {}), RateLimitedError);
    expect(error.message).toBe(FINANCE_MESSAGES.rateLimited);
    expect(await payerNotices(world.entry.id)).toHaveLength(3);
  });

  it('recado acima de 500 caracteres: 422 no campo; nada gravado', async () => {
    const world = await chargeWorld();
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const error = await expectRejects(
      notifyPayerPaid(token, { message: 'a'.repeat(501) }),
      ValidationError,
    );
    expect(error.fieldErrors.message?.[0]).toContain('500');
    expect(await payerNotices(world.entry.id)).toEqual([]);
  });

  it('link revogado ou vencido → 410; cancelado → 410 com o aviso; pago → 409; inexistente → 404', async () => {
    const world = await chargeWorld();
    const revoked = await createFinanceChargeLink({
      entry: world.entry,
      columns: { revokedAt: new Date(), revokedReason: 'manual' },
    });
    const expired = await createFinanceChargeLink({
      entry: world.entry,
      columns: { expiresAt: new Date(Date.now() - 60_000) },
    });
    for (const { token } of [revoked, expired]) {
      const error = await expectRejects(notifyPayerPaid(token, {}), GoneError);
      expect(error.message).toBe(FINANCE_MESSAGES.linkUnavailable);
    }
    await expectRejects(notifyPayerPaid('b'.repeat(64), {}), NotFoundError);

    const canceled = await chargeWorld({
      entry: { status: 'canceled', canceledAt: new Date(), cancelReason: 'Cliente desistiu' },
    });
    const canceledLink = await createFinanceChargeLink({ entry: canceled.entry });
    const gone = await expectRejects(notifyPayerPaid(canceledLink.token, {}), GoneError);
    expect(gone.message).toBe(FINANCE_MESSAGES.linkCanceled);

    const paid = await chargeWorld();
    await createFinancePayment({ entry: paid.entry });
    const paidLink = await createFinanceChargeLink({ entry: paid.entry });
    const conflict = await expectRejects(notifyPayerPaid(paidLink.token, {}), ConflictError);
    expect(conflict.message).toBe(CHARGE_MESSAGES.payerAlreadyPaid);

    expect(await getDb().select().from(financeCollectionEvents)).toEqual([]);
  });
});

describe('"Já paguei" pelo portal', () => {
  it('client_admin do cliente avisa (via portal, sem IP gravado) e a régua pausa', async () => {
    const world = await chargeWorld();
    const clientAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [world.client] });
    const result = await notifyPayerPaidInPortal(await contextFor(clientAdmin), {
      entryUlid: world.entry.ulid,
      message: 'Pago via TED.',
    });
    expect(result.message).toBe(FINANCE_MESSAGES.payerNotified);
    const [notice] = await payerNotices(world.entry.id);
    expect(notice).toMatchObject({ message: 'Pago via TED.', ip: null, chargeLinkId: null });
    const [row] = await noticesFor(world.owner.id);
    expect(row?.data).toMatchObject({ via: 'portal' });
    expect(mailsTo(world.owner.email)[0]?.text).toContain('pelo portal');
    expect((await reloadFinanceEntry(world.entry.id)).remindersSnoozedUntil).toBe(
      addCalendarDays(recifeToday(), 3),
    );
  });

  it('client_admin de outro cliente, client_viewer e agência: 403; título pago: 409', async () => {
    const world = await chargeWorld();
    const strangers = [
      await createUser({ role: RoleName.ClientAdmin, clients: [await createClient()] }),
      await createUser({ role: RoleName.ClientViewer, clients: [world.client] }),
      world.owner,
    ];
    for (const user of strangers) {
      await expectRejects(
        notifyPayerPaidInPortal(await contextFor(user), { entryUlid: world.entry.ulid }),
        ForbiddenError,
      );
    }
    expect(await payerNotices(world.entry.id)).toEqual([]);

    const clientAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [world.client] });
    await createFinancePayment({ entry: world.entry });
    const error = await expectRejects(
      notifyPayerPaidInPortal(await contextFor(clientAdmin), { entryUlid: world.entry.ulid }),
      ConflictError,
    );
    expect(error.message).toBe(CHARGE_MESSAGES.payerAlreadyPaid);
  });

  it('título escondido do cliente (client_visible = false): 403', async () => {
    const world = await chargeWorld();
    await getDb()
      .update(financeEntries)
      .set({ clientVisible: false })
      .where(eq(financeEntries.id, world.entry.id));
    const clientAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [world.client] });
    await expectRejects(
      notifyPayerPaidInPortal(await contextFor(clientAdmin), { entryUlid: world.entry.ulid }),
      ForbiddenError,
    );
  });
});
