import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { systemContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import {
  documentSequences,
  financeChargeLinks,
  financeEntries,
  financeEvents,
  financePayments,
} from '@/server/db/schema';
import { type CliIo, EXIT, runCli } from '@/server/modules/cli/commands';
import { applyFinanceRestore } from '@/server/modules/finance/restore';
import { currentDatabaseIsEmpty } from '@/server/modules/publishing/restore-guard';
import { CLI_RUN, readRestoreList } from '@/server/modules/publishing/restore-list';
import {
  DocumentSequenceScope,
  FinanceChargeLinkRevokedReason,
  FinanceDirection,
  FinanceEventSource,
  FinanceEventType,
} from '@/shared/enums';
import { agencyToday } from '@/shared/rules/agency-time';
import { FINANCE_RESTORE_TEXT, restoreSnoozedUntil } from '@/shared/rules/finance-restore';
import { parseRestorePoint } from '@/shared/rules/restore-guard';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient } from '../../helpers/factories';
import {
  createFinanceChargeLink,
  createFinanceEntry,
  createFinancePayment,
  reloadFinanceEntry,
} from '../../helpers/finance';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * O financeiro na guarda de restauração e na volta ao Laravel (ESPEC-FASES-2-4, A.15 e H.9; passo
 * F4-9): o `posts:before-restore` lista e guarda os títulos recebidos, criados e os recebimentos
 * estornados depois do ponto, os links de cobrança emitidos ou revogados depois dele e a numeração
 * do `receivable`; o `posts:after-restore` adia os lembretes, desativa os links, sobe a numeração e
 * lista o que registrar, lançar e estornar de novo; o `posts:laravel-rollback` recusa sem
 * `--aceito-perder-financeiro`; `currentDatabaseIsEmpty` olha os lançamentos.
 */

setupTemporaryStorage('rj-finance-guarda-');

function cli(now: Date) {
  const out: string[] = [];
  const err: string[] = [];
  const log = captureLogger();
  return {
    out,
    err,
    run: (...argv: string[]) =>
      runCli(
        argv,
        { out: (t) => out.push(t), err: (t) => err.push(t), ask: null } satisfies CliIo,
        { now: () => now, logger: log.logger },
      ),
  };
}

const HOUR = 60 * 60 * 1000;

/** O `--desde` "AAAA-MM-DD HH:MM" (UTC) de algumas horas atrás. */
function desdeHoursAgo(now: Date, hours: number): string {
  const iso = new Date(now.getTime() - hours * HOUR).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

/** Grava em `finance_payments` (imutável por gatilho) o que o banco restaurado teria. */
async function withPaymentTriggersOff(run: () => Promise<unknown>): Promise<void> {
  await getDb().execute(sql.raw('alter table finance_payments disable trigger user'));
  try {
    await run();
  } finally {
    await getDb().execute(sql.raw('alter table finance_payments enable trigger user'));
  }
}

describe('guarda de restauração: financeiro', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('before-restore guarda recebidos, criados, estornados, links e numeração; after-restore adia a régua, desativa os links, sobe a numeração e lista o que refazer; rodar de novo não repete', async () => {
    const now = new Date();
    const earlier = new Date(now.getTime() - 3 * HOUR);
    const desde = desdeHoursAgo(now, 2);
    const client = await createClient({ name: 'Clínica Sol' });

    // Recebido depois do ponto (título de antes); o link dele ainda estava válido no ponto.
    const settled = await createFinanceEntry({
      clientId: client.id,
      code: '2027/0012',
      codeYear: 2027,
      codeSeq: 12,
      createdAt: earlier,
    });
    const { link: settledLink } = await createFinanceChargeLink({
      entry: settled,
      columns: { createdAt: earlier },
    });
    const settledPayment = await createFinancePayment({ entry: settled });
    // Criado depois do ponto.
    const created = await createFinanceEntry({ clientId: client.id, amountCents: 45_000 });
    // Recebimento de antes do ponto, estornado depois dele.
    const voidedEntry = await createFinanceEntry({ clientId: client.id, createdAt: earlier });
    const voided = await createFinancePayment({
      entry: voidedEntry,
      settle: false,
      columns: { createdAt: earlier, voidedAt: now, voidReason: 'Lançado em dobro' },
    });
    // Link de antes do ponto, revogado depois dele.
    const otherEntry = await createFinanceEntry({ clientId: client.id, createdAt: earlier });
    const { link: revokedLink } = await createFinanceChargeLink({
      entry: otherEntry,
      columns: {
        createdAt: earlier,
        revokedAt: now,
        revokedReason: FinanceChargeLinkRevokedReason.Manual,
      },
    });
    // A numeração dos títulos usada depois do ponto.
    await getDb()
      .insert(documentSequences)
      .values({ scope: DocumentSequenceScope.Receivable, year: 2027, lastValue: 12 });

    const before = cli(now);
    expect(
      await before.run('posts:before-restore', `--desde=${desde}`),
      before.err.join('\n'),
    ).toBe(EXIT.ok);
    const printed = before.out.join('\n');
    expect(printed).toContain(
      `${FINANCE_RESTORE_TEXT.beforeHeading} ${FINANCE_RESTORE_TEXT.settled(1)}`,
    );
    expect(printed).toContain(`${settled.ulid}  2027/0012 (Clínica Sol)  recebido depois do ponto`);
    expect(printed).toContain(FINANCE_RESTORE_TEXT.created(1));
    expect(printed).toContain(created.ulid);
    expect(printed).toContain(FINANCE_RESTORE_TEXT.voided(1));
    expect(printed).toContain(voided.ulid);
    expect(printed).toContain('link(s) de cobrança desativado(s)');

    const point = parseRestorePoint(desde, now);
    if (point === null) throw new Error('ponto inválido');
    const stored = await readRestoreList(point, now);
    if (stored.kind !== 'ok') throw new Error(`lista: ${stored.kind}`);
    expect(stored.list.finance).toEqual({
      settled: [settled.ulid],
      created: [created.ulid],
      voided: [voided.ulid],
    });
    // Só o revogado depois do ponto (o do título recebido estava válido no ponto: quem o desativa
    // é a seção `finance`, pelo título).
    expect(stored.list.revoked.financeChargeLinks).toEqual([revokedLink.ulid]);
    expect(stored.list.sequences).toContainEqual({
      scope: DocumentSequenceScope.Receivable,
      year: 2027,
      last: 12,
    });

    // "Restaura": o banco volta ao ponto (sem o recebimento, sem o título novo, sem o estorno, com
    // o link de novo válido e a numeração para trás).
    await withPaymentTriggersOff(async () => {
      await getDb().delete(financePayments).where(eq(financePayments.id, settledPayment.id));
      await getDb()
        .update(financePayments)
        .set({ voidedAt: null, voidReason: null })
        .where(eq(financePayments.id, voided.id));
    });
    await getDb()
      .update(financeEntries)
      .set({ paidCents: 0, paidOn: null, status: 'open' })
      .where(eq(financeEntries.id, settled.id));
    await getDb().delete(financeEntries).where(eq(financeEntries.id, created.id));
    await getDb()
      .update(financeChargeLinks)
      .set({ revokedAt: null, revokedReason: null })
      .where(eq(financeChargeLinks.id, revokedLink.id));
    await getDb()
      .update(documentSequences)
      .set({ lastValue: 3 })
      .where(eq(documentSequences.scope, DocumentSequenceScope.Receivable));

    const after = cli(now);
    expect(await after.run('posts:after-restore', `--desde=${desde}`), after.err.join('\n')).toBe(
      EXIT.ok,
    );
    const applied = after.out.join('\n');
    expect(applied).toContain(FINANCE_RESTORE_TEXT.afterSettled);
    expect(applied).toContain(`${settled.ulid}  2027/0012 (Clínica Sol)`);
    expect(applied).toContain(FINANCE_RESTORE_TEXT.linksRevoked(1));
    expect(applied).toContain(FINANCE_RESTORE_TEXT.afterCreated);
    expect(applied).toContain(created.ulid);
    expect(applied).toContain(FINANCE_RESTORE_TEXT.afterVoided);
    expect(applied).toContain(voided.ulid);
    expect(applied).toContain('Números 2027/0004 a 2027/0012');

    // A régua do título recebido fica adiada 7 dias; os links válidos voltaram a ser desativados.
    const reloaded = await reloadFinanceEntry(settled.id);
    expect(reloaded.remindersSnoozedUntil).toBe(restoreSnoozedUntil(agencyToday(now), null));
    const links = await getDb().select().from(financeChargeLinks);
    for (const link of links) {
      expect(link.revokedAt, link.ulid).not.toBeNull();
    }
    expect(links.find((link) => link.id === revokedLink.id)?.revokedReason).toBe(
      FinanceChargeLinkRevokedReason.Restore,
    );
    expect(links.find((link) => link.id === settledLink.id)?.revokedReason).toBe(
      FinanceChargeLinkRevokedReason.Restore,
    );
    const [sequence] = await getDb()
      .select()
      .from(documentSequences)
      .where(
        and(
          eq(documentSequences.scope, DocumentSequenceScope.Receivable),
          eq(documentSequences.year, 2027),
        ),
      );
    expect(sequence?.lastValue).toBe(12);
    const restored = await getDb()
      .select()
      .from(financeEvents)
      .where(eq(financeEvents.event, FinanceEventType.RestoredAfterBackup));
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({
      entityUlid: settled.ulid,
      clientUlid: client.ulid,
      source: FinanceEventSource.Restauracao,
    });

    // De novo (só confirma): não encurta o adiamento nem grava outro evento.
    const again = cli(now);
    expect(await again.run('posts:after-restore', `--desde=${desde}`), again.err.join('\n')).toBe(
      EXIT.ok,
    );
    expect(
      await getDb()
        .select()
        .from(financeEvents)
        .where(eq(financeEvents.event, FinanceEventType.RestoredAfterBackup)),
    ).toHaveLength(1);
    expect((await reloadFinanceEntry(settled.id)).remindersSnoozedUntil).toBe(
      reloaded.remindersSnoozedUntil,
    );
  });

  it('a lista sem a seção do financeiro (anterior à Fase 4) não faz nada; o adiamento maior que já havia fica', async () => {
    expect(await applyFinanceRestore({}, new Date())).toEqual({
      settled: [],
      linksRevoked: 0,
      missing: [],
      voided: [],
    });
    const entry = await createFinanceEntry({ remindersSnoozedUntil: '2099-01-01' });
    const result = await applyFinanceRestore(
      { finance: { settled: [entry.ulid], created: [], voided: [] } },
      new Date(),
    );
    expect(result.settled).toEqual([
      expect.objectContaining({ ulid: entry.ulid, snoozedUntil: '2099-01-01' }),
    ]);
    expect((await reloadFinanceEntry(entry.id)).remindersSnoozedUntil).toBe('2099-01-01');
    expect(await getDb().select().from(financeEvents)).toEqual([]);
  });

  it('laravel-rollback recusa com financeiro sem --aceito-perder-financeiro (nada é gerado); com a opção, avisa e segue; sem financeiro, nem cita', async () => {
    const plain = cli(new Date());
    expect(await plain.run('posts:laravel-rollback')).toBe(EXIT.ok);
    expect([...plain.out, ...plain.err].join('\n')).not.toContain('financeiro');

    const entry = await createFinanceEntry();
    await createFinancePayment({ entry });
    await createFinanceEntry({ direction: FinanceDirection.Payable });

    const refused = cli(new Date());
    expect(await refused.run('posts:laravel-rollback')).toBe(EXIT.failed);
    expect(refused.err.join('\n')).toBe(FINANCE_RESTORE_TEXT.rollbackRefused(2, 1, CLI_RUN));
    expect(refused.out).toEqual([]);

    const accepted = cli(new Date());
    expect(
      await accepted.run('posts:laravel-rollback', '--aceito-perder-financeiro'),
      accepted.err.join('\n'),
    ).toBe(EXIT.ok);
    expect(accepted.out[0]).toBe(FINANCE_RESTORE_TEXT.rollbackAccepted(2, 1));
  });

  it('currentDatabaseIsEmpty: um lançamento (mesmo a pagar, sem cliente) basta para o banco não ser "vazio"', async () => {
    expect(await currentDatabaseIsEmpty(systemContext())).toBe(true);
    await createFinanceEntry({ direction: FinanceDirection.Payable });
    expect(await currentDatabaseIsEmpty(systemContext())).toBe(false);
  });
});
