import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  clients,
  documentSequences,
  financeEntries,
  financeEvents,
  systemHeartbeats,
} from '@/server/db/schema';
import { type CliIo, EXIT, runCli } from '@/server/modules/cli/commands';
import { checkFinanceIntegrity } from '@/server/modules/finance/check';
import { runFinanceDaily } from '@/server/modules/finance/daily';
import {
  RESTORE_LIST_PATH,
  restoreInvalidMessage,
  writeRestoreList,
} from '@/server/modules/publishing/restore-list';
import { withTryAdvisoryLock } from '@/server/modules/publishing/step-lock';
import { resolveStoragePath } from '@/server/storage';
import {
  FINANCE_DAILY_LOCK_KEY,
  FINANCE_DAILY_TEXT,
  FINANCE_HEARTBEAT_NAME,
} from '@/shared/rules/finance-daily';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient } from '../../helpers/factories';
import {
  createFinanceEntry,
  createFinancePayment,
  createFinanceRecurrence,
} from '../../helpers/finance';
import { captureLogger } from '../../helpers/log-capture';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Rotina diária do financeiro (ESPEC-FASES-2-4, A.11, H.8 e H.11; passo F4-5): `financeiro-diario`
 * e a CLI (`finance:daily`, `finance:check`) contra o banco real — geração idempotente no "hoje" de
 * Recife, a lista do `posts:before-restore` que para a rotina, duas rotinas ao mesmo tempo (a trava
 * `finance-daily`), a conferência e o batimento `financeiro`.
 */

setupTemporaryStorage('rj-fin-daily-');

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  await rm(resolveStoragePath(RESTORE_LIST_PATH), { force: true });
});

const JAN_5 = new Date('2027-01-05T09:17:00Z');

async function heartbeat() {
  const [row] = await getDb()
    .select()
    .from(systemHeartbeats)
    .where(eq(systemHeartbeats.name, FINANCE_HEARTBEAT_NAME));
  return row ?? null;
}

async function entriesOf(recurrenceId: number) {
  return getDb()
    .select()
    .from(financeEntries)
    .where(eq(financeEntries.recurrenceId, recurrenceId))
    .orderBy(asc(financeEntries.competence));
}

function cli(now: Date) {
  const out: string[] = [];
  const err: string[] = [];
  const log = captureLogger();
  return {
    out,
    err,
    log,
    run: (...argv: string[]) =>
      runCli(
        argv,
        { out: (t) => out.push(t), err: (t) => err.push(t), ask: null } satisfies CliIo,
        { now: () => now, logger: log.logger },
      ),
  };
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

describe('rotina financeiro-diario', () => {
  it('gera os fees ativos (pula o pausado e o de cliente arquivado), grava o batimento e guarda só contagens; rodar de novo não gera nada', async () => {
    const client = await createClient({ name: 'Padaria Sigilosa' });
    const { recurrence } = await createFinanceRecurrence({
      clientId: client.id,
      startsOn: '2027-01-01',
    });
    const paused = (await createFinanceRecurrence({ startsOn: '2027-01-01', status: 'paused' }))
      .recurrence;
    const archivedClient = await createClient({ name: 'Cliente Arquivado' });
    await getDb()
      .update(clients)
      .set({ deletedAt: new Date() })
      .where(eq(clients.id, archivedClient.id));
    const archived = (
      await createFinanceRecurrence({ clientId: archivedClient.id, startsOn: '2027-01-01' })
    ).recurrence;

    const capture = captureLogger();
    const result = await runFinanceDaily({ now: JAN_5, logger: capture.logger });
    expect(result).toMatchObject({
      ran: true,
      today: '2027-01-05',
      status: 'ok',
      generated: 3,
      recurrences: 1,
      locked: 0,
      failed: 0,
      adjustmentAlerts: 0,
      endAlerts: 0,
      issues: 0,
    });
    if (!result.ran) throw new Error('não rodou');
    expect(result.summary).toBe(
      '3 parcelas de fee geradas (1 fee); 0 avisos de reajuste e nenhum de fim; conferência sem divergência.',
    );
    expect(JSON.stringify(result)).not.toContain('Padaria Sigilosa');
    expect(capture.text()).not.toContain('Padaria Sigilosa');
    expect((await entriesOf(recurrence.id)).map((entry) => entry.competence)).toEqual([
      '2027-01-01',
      '2027-02-01',
      '2027-03-01',
    ]);
    expect(await entriesOf(paused.id)).toEqual([]);
    expect(await entriesOf(archived.id)).toEqual([]);
    const created = await getDb()
      .select()
      .from(financeEvents)
      .where(eq(financeEvents.event, 'created'));
    expect(created.map((event) => [event.source, event.actorLabel])).toEqual([
      ['rotina', 'Rotina automática'],
      ['rotina', 'Rotina automática'],
      ['rotina', 'Rotina automática'],
    ]);

    const beat = await heartbeat();
    expect(beat).toMatchObject({ lastStatus: 'ok', lastMessage: result.summary });
    expect(beat?.lastRunAt?.toISOString()).toBe(JAN_5.toISOString());

    const later = new Date('2027-01-05T15:00:00Z');
    const again = await runFinanceDaily({ now: later, logger: captureLogger().logger });
    expect(again).toMatchObject({ ran: true, generated: 0, recurrences: 0, status: 'ok' });
    expect(await entriesOf(recurrence.id)).toHaveLength(3);
    expect((await heartbeat())?.lastRunAt?.toISOString()).toBe(later.toISOString());
  });

  it('fuso de Recife: 02:30 UTC de 01/02 ainda é 31/01 em Recife (abril não sai); 03:30 UTC já é 01/02 (abril sai)', async () => {
    const { recurrence } = await createFinanceRecurrence({
      startsOn: '2027-01-01',
      nextCompetence: '2027-04-01',
    });
    const before = await runFinanceDaily({
      now: new Date('2027-02-01T02:30:00Z'),
      logger: captureLogger().logger,
    });
    expect(before).toMatchObject({ ran: true, today: '2027-01-31', generated: 0 });
    const after = await runFinanceDaily({
      now: new Date('2027-02-01T03:30:00Z'),
      logger: captureLogger().logger,
    });
    expect(after).toMatchObject({ ran: true, today: '2027-02-01', generated: 1 });
    expect((await entriesOf(recurrence.id)).map((entry) => entry.competence)).toEqual([
      '2027-04-01',
    ]);
  });

  it('pula com a lista do posts:before-restore pendente ou ilegível: nada é gerado, o batimento não muda e o log diz por quê', async () => {
    const { recurrence } = await createFinanceRecurrence({ startsOn: '2027-01-01' });
    await pendingRestoreList();
    const capture = captureLogger();
    expect(await runFinanceDaily({ now: JAN_5, logger: capture.logger })).toEqual({
      ran: false,
      suspended: 'pending',
    });
    expect(capture.text()).toContain('Rotina do financeiro parada');
    expect(await entriesOf(recurrence.id)).toEqual([]);
    expect(await heartbeat()).toBeNull();

    const pendingCli = cli(JAN_5);
    expect(await pendingCli.run('finance:daily')).toBe(EXIT.failed);
    expect(pendingCli.err.join('\n')).toContain('posts:after-restore');

    const file = resolveStoragePath(RESTORE_LIST_PATH);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '{ isto não é a lista');
    expect(await runFinanceDaily({ now: JAN_5, logger: captureLogger().logger })).toEqual({
      ran: false,
      suspended: 'invalid',
    });
    const invalidCli = cli(JAN_5);
    expect(await invalidCli.run('finance:daily')).toBe(EXIT.failed);
    expect(invalidCli.err).toEqual([restoreInvalidMessage()]);
    expect(await entriesOf(recurrence.id)).toEqual([]);
  });

  it('duas rotinas ao mesmo tempo: uma passada por vez (a outra sai sem fazer nada) e nenhum mês duplicado; a CLI com a rotina rodando sai com 1', async () => {
    const fees = await Promise.all(
      [1, 2, 3].map(() => createFinanceRecurrence({ startsOn: '2027-01-01' })),
    );
    const results = await Promise.all([
      runFinanceDaily({ now: JAN_5, logger: captureLogger().logger }),
      runFinanceDaily({ now: JAN_5, logger: captureLogger().logger }),
    ]);
    const generated = results.reduce((sum, result) => sum + (result.ran ? result.generated : 0), 0);
    expect(generated).toBe(9);
    for (const result of results) {
      expect(result.ran || 'busy' in result).toBe(true);
    }
    for (const { recurrence } of fees) {
      expect((await entriesOf(recurrence.id)).map((entry) => entry.competence)).toEqual([
        '2027-01-01',
        '2027-02-01',
        '2027-03-01',
      ]);
    }
    const seqs = (await getDb().select({ seq: financeEntries.codeSeq }).from(financeEntries))
      .map((row) => row.seq)
      .sort((a, b) => (a ?? 0) - (b ?? 0));
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    // Com a trava segura (o worker rodando a rotina), a outra execução e a CLI não fazem nada.
    const held = await withTryAdvisoryLock(FINANCE_DAILY_LOCK_KEY, async () => {
      const busy = await runFinanceDaily({ now: JAN_5, logger: captureLogger().logger });
      const run = cli(JAN_5);
      const code = await run.run('finance:daily');
      return { busy, code, err: run.err };
    });
    if (!held.acquired) throw new Error('a trava devia estar livre');
    expect(held.value.busy).toEqual({ ran: false, busy: true });
    expect(held.value.code).toBe(EXIT.failed);
    expect(held.value.err).toEqual([FINANCE_DAILY_TEXT.busy]);
  });
});

describe('conferência (checkFinanceIntegrity e finance:check)', () => {
  it('soma dos recebimentos, data do pagamento e numeração atrás do maior código viram divergência: log error só com tipos e ULIDs, batimento "divergencia", CLI lista e sai com 1; corrigido, sai com 0', async () => {
    const client = await createClient({ name: 'Clínica Segredo' });
    const wrongSum = await createFinanceEntry({
      clientId: client.id,
      code: '2033/0001',
      codeYear: 2033,
      codeSeq: 1,
      paidCents: 100,
    });
    const paid = await createFinanceEntry({
      clientId: client.id,
      code: '2033/0002',
      codeYear: 2033,
      codeSeq: 2,
    });
    await createFinancePayment({ entry: paid, principalCents: 50_000 });
    await getDb()
      .update(financeEntries)
      .set({ paidOn: '2027-01-20' })
      .where(eq(financeEntries.id, paid.id));
    await createFinanceEntry({
      clientId: client.id,
      code: '2031/0005',
      codeYear: 2031,
      codeSeq: 5,
    });
    await createFinanceEntry({
      clientId: client.id,
      code: '2032/0001',
      codeYear: 2032,
      codeSeq: 1,
    });
    await getDb()
      .insert(documentSequences)
      .values([
        { scope: 'receivable', year: 2031, lastValue: 3 },
        // Contador à frente do maior código (exclusão LGPD ou piso da restauração): não é divergência.
        { scope: 'receivable', year: 2033, lastValue: 9 },
      ]);

    const check = await checkFinanceIntegrity();
    expect(check.ok).toBe(false);
    expect(check.total).toBe(4);
    expect(check.issues.map((issue) => issue.kind).sort()).toEqual([
      'paid_on',
      'paid_sum',
      'sequence_behind',
      'sequence_missing',
    ]);
    expect(check.issues.find((issue) => issue.kind === 'paid_sum')).toMatchObject({
      entryUlid: wrongSum.ulid,
      code: '2033/0001',
      expected: 0,
      actual: 100,
    });
    expect(check.issues.find((issue) => issue.kind === 'paid_on')).toMatchObject({
      entryUlid: paid.ulid,
      expected: '2027-01-08',
      actual: '2027-01-20',
    });
    expect(check.issues.find((issue) => issue.kind === 'sequence_behind')).toMatchObject({
      year: 2031,
      expected: 5,
      actual: 3,
    });
    expect(check.issues.find((issue) => issue.kind === 'sequence_missing')).toMatchObject({
      year: 2032,
    });

    const capture = captureLogger();
    const result = await runFinanceDaily({ now: JAN_5, logger: capture.logger });
    expect(result).toMatchObject({ ran: true, status: 'divergencia', issues: 4 });
    const errors = capture.lines.filter((line) => line.level === 'error');
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors[0])).toContain(wrongSum.ulid);
    expect(capture.text()).not.toContain('Clínica Segredo');
    expect(capture.text()).not.toContain('Gestão de redes');
    expect(await heartbeat()).toMatchObject({ lastStatus: 'divergencia' });
    expect((await heartbeat())?.lastMessage).toContain('a conferência achou 4 divergências');

    const run = cli(JAN_5);
    expect(await run.run('finance:check')).toBe(EXIT.failed);
    const text = run.out.join('\n');
    expect(text).toContain(`Título 2033/0001 (${wrongSum.ulid})`);
    expect(text).toMatch(/esperado: R\$\s0,00; gravado: R\$\s1,00/);
    expect(text).toContain('Numeração de 2031');
    expect(text).toContain('Numeração de 2032');
    expect(text).toContain(FINANCE_DAILY_TEXT.checkFooter(4));
    expect(text).not.toContain('Clínica Segredo');

    await getDb()
      .update(financeEntries)
      .set({ paidCents: 0 })
      .where(eq(financeEntries.id, wrongSum.id));
    await getDb()
      .update(financeEntries)
      .set({ paidOn: '2027-01-08' })
      .where(eq(financeEntries.id, paid.id));
    await getDb()
      .update(documentSequences)
      .set({ lastValue: 5 })
      .where(eq(documentSequences.year, 2031));
    await getDb()
      .insert(documentSequences)
      .values({ scope: 'receivable', year: 2032, lastValue: 1 });
    const fixed = cli(JAN_5);
    expect(await fixed.run('finance:check')).toBe(EXIT.ok);
    expect(fixed.out).toEqual([FINANCE_DAILY_TEXT.checkOk]);
  });

  it('finance:daily pela CLI imprime o resumo (código 0) e marca as parcelas como vindas da linha de comando', async () => {
    await createFinanceRecurrence({ startsOn: '2027-01-01' });
    const run = cli(JAN_5);
    expect(await run.run('finance:daily')).toBe(EXIT.ok);
    expect(run.out).toEqual([
      '3 parcelas de fee geradas (1 fee); 0 avisos de reajuste e nenhum de fim; conferência sem divergência.',
    ]);
    const created = await getDb()
      .select({ source: financeEvents.source })
      .from(financeEvents)
      .where(eq(financeEvents.event, 'created'));
    expect(created.map((row) => row.source)).toEqual(['cli', 'cli', 'cli']);
  });
});
