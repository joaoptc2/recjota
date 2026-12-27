import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, getPool } from '@/server/db/client';
import {
  clients,
  commercialLeads,
  financeChargeLinks,
  financeClientProfiles,
  financeCollectionEvents,
  financeEntries,
  financeEvents,
  financeFiles,
  financeInvoices,
  financePayments,
  financeRecurrences,
  quotes,
  users,
} from '@/server/db/schema';
import { FinanceEventEntity, FinanceEventSource, FinanceEventType, RoleName } from '@/shared/enums';
import { FINANCE_LGPD_TEXT } from '@/shared/rules/finance-lgpd';
import { createLead, createSentQuote } from '../../helpers/commercial';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceChargeLink,
  createFinanceClientProfile,
  createFinanceCollectionEvent,
  createFinanceEntry,
  createFinanceEvent,
  createFinanceFile,
  createFinanceInvoice,
  createFinancePayment,
  createFinanceRecurrence,
  financeCategory,
  reloadFinanceEntry,
  reminderEventColumns,
} from '../../helpers/finance';
import { sqlState } from '../../helpers/locks';

/**
 * Schema do financeiro no banco real (ESPEC-FASES-2-4, H.3, H.11; passo F4-2): cada CHECK de
 * integridade de H.3.5 violado por SQL direto; os triggers (`lock_version`, `finance_payments_guard`,
 * `finance_events` só de inclusão); os índices únicos parciais de idempotência; as FKs da retenção
 * fiscal (o título e a nota ficam, o resto cascateia com o cliente) e o `TRUNCATE` do `resetDb`.
 */

async function rejected(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error('esperava que o banco recusasse');
}

async function expectState(promise: Promise<unknown>, code: string): Promise<Error> {
  const error = await rejected(promise);
  expect(sqlState(error), error.message).toBe(code);
  return error;
}

const q = (text: string, values: unknown[] = []) => getPool().query(text, values);

/** Conta quantas linhas a tabela tem (com filtro opcional por id). */
async function count(table: string, id?: number): Promise<number> {
  const { rows } = await q(
    `select count(*)::int as total from ${table}${id === undefined ? '' : ' where id = $1'}`,
    id === undefined ? [] : [id],
  );
  return Number(rows[0]?.total);
}

/**
 * Roda `statement` numa transação marcada como a exclusão LGPD do cliente `clientUlid` (a marca
 * `recjota.finance_erase_client`, só da transação). Desde a 0015 o `detachClientFinance` não põe a
 * marca: quem a põe são as funções do dono chamadas no DELETE do cliente
 * (`finance_erase_client_entries`, 0015, e `finance_erase_client_events`, 0014). Aqui o teste a põe
 * à mão, como o superusuário (dono das tabelas), para exercitar as portas estreitas dos guardas; a
 * do recebimento só abre com o dono da tabela no comando (0015), e o papel do app não tem UPDATE em
 * `finance_events`.
 */
async function inErasingTransaction(
  clientUlid: string,
  statement: string,
  values: unknown[],
): Promise<void> {
  const conn = await getPool().connect();
  try {
    await conn.query('begin');
    await conn.query("select set_config('recjota.finance_erase_client', $1, true)", [clientUlid]);
    await conn.query(statement, values);
    await conn.query('commit');
  } catch (error) {
    await conn.query('rollback');
    throw error;
  } finally {
    conn.release();
  }
}

let ulidCounter = 0;
/** ULID fictício para os INSERTs por SQL (a coluna é preenchida pelo app, não pelo banco). */
function fakeUlid(): string {
  ulidCounter += 1;
  return `01JTESTEPAGAMENT${String(ulidCounter).padStart(10, '0')}`;
}

describe('financeiro: schema, CHECKs e triggers no banco', () => {
  beforeEach(async () => {
    await resetDb();
  });

  describe('CHECKs de integridade (INTEGRITY_CHECKS) violados por SQL direto', () => {
    interface Fixture {
      accountId: number;
      recurrenceId: number;
      amountId: number;
      receivableId: number;
      payableId: number;
      invoiceId: number;
      invoiceFileId: number;
    }

    /** Insere um recebimento por SQL (o UPDATE não serve: o guarda recusa antes do CHECK). */
    function insertPayment(
      f: Fixture,
      parts: { cash: number; principal: number; charges: number; discount: number },
      extra = '',
    ): [string, unknown[]] {
      return [
        `insert into finance_payments (ulid, entry_id, account_id, paid_on, cash_cents, principal_cents,
           charges_cents, discount_cents, method, idempotency_key${extra === '' ? '' : ', void_reason'})
         values ($1, $2, $3, '2027-01-08', $4, $5, $6, $7, 'pix', $8${extra === '' ? '' : ', $9'})`,
        [
          fakeUlid(),
          f.receivableId,
          f.accountId,
          parts.cash,
          parts.principal,
          parts.charges,
          parts.discount,
          randomUUID(),
          ...(extra === '' ? [] : [extra]),
        ],
      ];
    }

    /** Cada CHECK que não é de enum, com o comando que viola só ele numa linha válida. */
    const VIOLATIONS: Record<string, (f: Fixture) => [string, unknown[]]> = {
      finance_accounts_opening_balance_pair_check: (f) => [
        'update finance_accounts set opening_balance_cents = 1000, opening_balance_on = null where id = $1',
        [f.accountId],
      ],
      finance_accounts_card_days_check: (f) => [
        'update finance_accounts set card_closing_day = 5 where id = $1',
        [f.accountId],
      ],
      finance_recurrences_due_day_range_check: (f) => [
        'update finance_recurrences set due_day = 32 where id = $1',
        [f.recurrenceId],
      ],
      finance_recurrences_month_offset_range_check: (f) => [
        'update finance_recurrences set due_month_offset = 2 where id = $1',
        [f.recurrenceId],
      ],
      finance_recurrences_dates_check: (f) => [
        "update finance_recurrences set ends_on = '2027-03-15' where id = $1",
        [f.recurrenceId],
      ],
      finance_recurrences_months_ahead_range_check: (f) => [
        'update finance_recurrences set months_ahead = 7 where id = $1',
        [f.recurrenceId],
      ],
      finance_recurrence_amounts_positive_check: (f) => [
        'update finance_recurrence_amounts set amount_cents = 0 where id = $1',
        [f.amountId],
      ],
      finance_entries_code_direction_check: (f) => [
        "update finance_entries set code = '2026/9999', code_year = 2026, code_seq = 9999 where id = $1",
        [f.payableId],
      ],
      finance_entries_client_check: (f) => [
        'update finance_entries set client_id = null where id = $1',
        [f.receivableId],
      ],
      finance_entries_competence_first_day_check: (f) => [
        "update finance_entries set competence = '2027-01-02' where id = $1",
        [f.receivableId],
      ],
      finance_entries_amount_range_check: (f) => [
        'update finance_entries set amount_cents = 1000000000 where id = $1',
        [f.receivableId],
      ],
      finance_entries_paid_range_check: (f) => [
        'update finance_entries set paid_cents = -1 where id = $1',
        [f.receivableId],
      ],
      finance_entries_status_coherence_check: (f) => [
        "update finance_entries set status = 'paid' where id = $1",
        [f.receivableId],
      ],
      finance_entries_installment_check: (f) => [
        "update finance_entries set installment_group = 'G', installment_number = 3, installment_count = 2 where id = $1",
        [f.receivableId],
      ],
      finance_entries_boleto_check: (f) => [
        "update finance_entries set boleto_url = 'http://bb.com.br/boleto' where id = $1",
        [f.receivableId],
      ],
      finance_payments_cash_positive_check: (f) =>
        insertPayment(f, { cash: 0, principal: 0, charges: 0, discount: 0 }),
      finance_payments_parts_check: (f) =>
        insertPayment(f, { cash: 100, principal: 150, charges: -50, discount: 0 }),
      finance_payments_balance_check: (f) =>
        insertPayment(f, { cash: 100, principal: 90, charges: 0, discount: 0 }),
      finance_payments_void_check: (f) =>
        insertPayment(f, { cash: 100, principal: 100, charges: 0, discount: 0 }, 'engano'),
      finance_invoices_amount_positive_check: (f) => [
        'update finance_invoices set amount_cents = 0 where id = $1',
        [f.invoiceId],
      ],
      finance_files_owner_check: (f) => [
        'update finance_files set entry_id = $2 where id = $1',
        [f.invoiceFileId, f.receivableId],
      ],
      // Fase 5 (ESPEC-FASE-5, G.4; migration 0021): só a receber nasce de galeria. O CHECK roda
      // antes da chave estrangeira (o id não precisa existir); também em db/schema.test.ts.
      finance_entries_gallery_check: (f) => [
        'update finance_entries set gallery_id = 999999 where id = $1',
        [f.payableId],
      ],
    };

    async function fixture(): Promise<Fixture> {
      const account = await createFinanceAccount();
      const { recurrence, amount } = await createFinanceRecurrence();
      const receivable = await createFinanceEntry();
      const payable = await createFinanceEntry({ direction: 'payable' });
      const invoice = await createFinanceInvoice();
      const invoiceFile = await createFinanceFile({ invoice });
      return {
        accountId: account.id,
        recurrenceId: recurrence.id,
        amountId: amount.id,
        receivableId: receivable.id,
        payableId: payable.id,
        invoiceId: invoice.id,
        invoiceFileId: invoiceFile.id,
      };
    }

    it('cada CHECK de integridade do financeiro tem um caso aqui (nenhum fica sem teste)', async () => {
      const { rows } = await q(
        `select c.conname from pg_constraint c
          where c.contype = 'c' and c.connamespace = 'public'::regnamespace
            and c.conrelid::regclass::text like 'finance\\_%'`,
      );
      const { rows: columns } = await q(
        `select table_name, column_name from information_schema.columns where table_schema = 'public'`,
      );
      const enumChecks = new Set(
        columns.map(
          (row: { table_name: string; column_name: string }) =>
            `${row.table_name}_${row.column_name}_check`,
        ),
      );
      const integrity = rows
        .map((row: { conname: string }) => row.conname)
        .filter((name: string) => !enumChecks.has(name))
        .sort();
      expect(integrity).toEqual(Object.keys(VIOLATIONS).sort());
      // Os 21 de H.3.5 e o da Fase 5 (`finance_entries_gallery_check`).
      expect(integrity).toHaveLength(22);
    });

    it.each(Object.keys(VIOLATIONS))('%s recusa a linha que o viola (23514)', async (name) => {
      const ids = await fixture();
      const violation = VIOLATIONS[name];
      expect(violation).toBeDefined();
      const [statement, values] = violation?.(ids) ?? ['', []];
      const error = await expectState(q(statement, values), '23514');
      expect(error.message).toContain(name);
    });

    it('as linhas válidas passam: a pagar sem código e sem cliente, cartão com os dias, cancelado com motivo, parcela 2 de 3, boleto https, nota de arquivo único', async () => {
      const card = await createFinanceAccount({ kind: 'card', cardClosingDay: 3, cardDueDay: 10 });
      expect(card.cardDueDay).toBe(10);
      await createFinanceAccount({ openingBalanceCents: -5000, openingBalanceOn: '2026-12-31' });
      const payable = await createFinanceEntry({ direction: 'payable', clientId: null });
      expect(payable.code).toBeNull();
      const canceled = await createFinanceEntry({
        status: 'canceled',
        paidCents: 50_000,
        canceledAt: new Date(),
        cancelReason: 'o cliente desistiu do saldo',
      });
      expect(canceled.status).toBe('canceled');
      await createFinanceEntry({
        installmentGroup: '01JTESTEGRUPO0000000000000',
        installmentNumber: 2,
        installmentCount: 3,
        boletoUrl: 'https://www.bb.com.br/boleto?id=1',
        boletoLine: '1'.repeat(47),
      });
      const anonymized = await createFinanceEntry({ clientId: null, anonymizedAt: new Date() });
      expect(anonymized.clientId).toBeNull();
      const entry = await createFinanceEntry();
      await createFinanceFile({ entry });
      await createFinanceRecurrence({ startsOn: '2027-02-01', endsOn: '2027-02-01' });
    });
  });

  describe('lock_version', () => {
    it('conta e fee: todo UPDATE soma 1, venha de onde vier, e o valor gravado à mão é ignorado', async () => {
      const account = await createFinanceAccount();
      const { recurrence } = await createFinanceRecurrence();
      for (const [table, id] of [
        ['finance_accounts', account.id],
        ['finance_recurrences', recurrence.id],
      ] as const) {
        await q(`update ${table} set lock_version = 99, updated_at = now() where id = $1`, [id]);
        await q(`update ${table} set updated_at = now() where id = $1`, [id]);
        const { rows } = await q(`select lock_version from ${table} where id = $1`, [id]);
        expect(rows[0]?.lock_version, table).toBe(2);
      }
    });

    it('título: soma quando muda o que se edita; a pausa e o adiamento da régua (o "Já paguei" do pagador) não somam', async () => {
      const entry = await createFinanceEntry();
      await q(
        "update finance_entries set reminders_snoozed_until = '2027-01-13', updated_at = now() where id = $1",
        [entry.id],
      );
      await q('update finance_entries set reminders_paused = true where id = $1', [entry.id]);
      expect((await reloadFinanceEntry(entry.id)).lockVersion).toBe(0);
      await q("update finance_entries set description = 'Outra descrição' where id = $1", [
        entry.id,
      ]);
      expect((await reloadFinanceEntry(entry.id)).lockVersion).toBe(1);
      // O valor gravado à mão é ignorado nos dois caminhos.
      await q(
        'update finance_entries set lock_version = 50, reminders_paused = false where id = $1',
        [entry.id],
      );
      expect((await reloadFinanceEntry(entry.id)).lockVersion).toBe(1);
      await q('update finance_entries set lock_version = 50, amount_cents = 160000 where id = $1', [
        entry.id,
      ]);
      expect((await reloadFinanceEntry(entry.id)).lockVersion).toBe(2);
      // Recebimento registrado muda o título: soma (a edição concorrente leva 409).
      const refreshed = await reloadFinanceEntry(entry.id);
      await createFinancePayment({ entry: refreshed, principalCents: 10_000 });
      expect((await reloadFinanceEntry(entry.id)).lockVersion).toBe(3);
    });
  });

  describe('finance_payments_guard', () => {
    async function paymentFixture() {
      const recorder = await createUser({ role: RoleName.Admin });
      const entry = await createFinanceEntry();
      const other = await createFinanceEntry();
      const account = await createFinanceAccount();
      const otherAccount = await createFinanceAccount();
      const payment = await createFinancePayment({
        entry,
        account,
        principalCents: 50_000,
        columns: { recordedBy: recorder.id, note: 'Pix do sócio' },
      });
      return { recorder, entry, other, account, otherAccount, payment };
    }

    it('nada do recebimento muda depois de gravado (título, conta, data, valores, chave, forma, observação, ULID)', async () => {
      const { payment, other, otherAccount } = await paymentFixture();
      const attempts: Array<[string, string]> = [
        ['entry_id', String(other.id)],
        ['account_id', String(otherAccount.id)],
        ['paid_on', "'2027-01-01'"],
        ['cash_cents', 'cash_cents + 1, principal_cents = principal_cents + 1'],
        ['charges_cents', 'charges_cents + 1, cash_cents = cash_cents + 1'],
        ['discount_cents', 'discount_cents + 1, principal_cents = principal_cents + 1'],
        ['idempotency_key', `'${randomUUID()}'`],
        ['method', "'boleto'"],
        ['note', "'outra'"],
        ['ulid', "'01JTESTEOUTROULID000000000'"],
        ['created_at', "now() - interval '1 day'"],
      ];
      for (const [column, value] of attempts) {
        const error = await expectState(
          q(`update finance_payments set ${column} = ${value} where id = $1`, [payment.id]),
          'P0001',
        );
        expect(error.message, column).toContain('Recebimento registrado não muda');
        expect(error.message, column).toContain(column);
      }
      const [kept] = await getDb()
        .select()
        .from(financePayments)
        .where(eq(financePayments.id, payment.id));
      expect(kept).toMatchObject({ principalCents: 50_000, method: 'pix', note: 'Pix do sócio' });
    });

    it('o estorno é o único UPDATE aceito, uma vez só: depois, motivo, data e autor não mudam e não voltam a nulo', async () => {
      const { payment, recorder } = await paymentFixture();
      const other = await createUser({ role: RoleName.Owner });
      await q(
        "update finance_payments set voided_at = now(), void_reason = 'lançado em duplicidade', voided_by = $2, updated_at = now() where id = $1",
        [payment.id, recorder.id],
      );
      for (const statement of [
        "update finance_payments set void_reason = 'outro motivo' where id = $1",
        "update finance_payments set voided_at = now() + interval '1 hour' where id = $1",
        'update finance_payments set voided_at = null, void_reason = null, voided_by = null where id = $1',
        `update finance_payments set voided_by = ${other.id} where id = $1`,
      ]) {
        await expectState(q(statement, [payment.id]), 'P0001');
      }
      const [kept] = await getDb()
        .select()
        .from(financePayments)
        .where(eq(financePayments.id, payment.id));
      expect(kept?.voidReason).toBe('lançado em duplicidade');
      expect(kept?.voidedBy).toBe(recorder.id);
    });

    it('o autor do estorno só entra junto com o estorno (nunca num recebimento válido)', async () => {
      const { payment, recorder } = await paymentFixture();
      // Sem a data e o motivo, o CHECK recusa; com o estorno já feito e o autor removido, outro
      // autor não entra (o guarda recusa).
      await expectState(
        q('update finance_payments set voided_by = $2 where id = $1', [payment.id, recorder.id]),
        '23514',
      );
      await q(
        "update finance_payments set voided_at = now(), void_reason = 'engano' where id = $1",
        [payment.id],
      );
      await expectState(
        q('update finance_payments set voided_by = $2 where id = $1', [payment.id, recorder.id]),
        'P0001',
      );
    });

    it('a pessoa removida deixa o recebimento e o estorno sem autor (o banco anula; nada mais muda)', async () => {
      const { payment, recorder } = await paymentFixture();
      await q(
        "update finance_payments set voided_at = now(), void_reason = 'engano', voided_by = $2 where id = $1",
        [payment.id, recorder.id],
      );
      await getDb().delete(users).where(eq(users.id, recorder.id));
      const [kept] = await getDb()
        .select()
        .from(financePayments)
        .where(eq(financePayments.id, payment.id));
      expect(kept).toMatchObject({ recordedBy: null, voidedBy: null, voidReason: 'engano' });
    });

    it('nenhum recebimento sai: DELETE direto recusa, e o título e a conta com recebimento não saem (restrict)', async () => {
      const { payment, entry, account } = await paymentFixture();
      const error = await expectState(
        q('delete from finance_payments where id = $1', [payment.id]),
        'P0001',
      );
      expect(error.message).toContain('estorne em vez de apagar');
      await expectState(q('delete from finance_entries where id = $1', [entry.id]), '23503');
      await expectState(q('delete from finance_accounts where id = $1', [account.id]), '23503');
      expect(await count('finance_payments', payment.id)).toBe(1);
    });

    it('exclusão LGPD (F415-01): só com a marca da transação e o título já anonimizado, a observação vira nula e o motivo do estorno troca de texto; nada mais', async () => {
      const { payment, entry } = await paymentFixture();
      await q(
        "update finance_payments set voided_at = now(), void_reason = 'Devolvido para Ana' where id = $1",
        [payment.id],
      );
      const lgpd = (statement: string) =>
        inErasingTransaction('01JTESTECLIENTEEXCLUIDO000', statement, [payment.id]);
      // Título ainda com cliente: a marca não basta (o guarda de sempre recusa).
      await expectState(lgpd('update finance_payments set note = null where id = $1'), 'P0001');
      await q('update finance_entries set client_id = null, anonymized_at = now() where id = $1', [
        entry.id,
      ]);
      // Título anonimizado, mas sem a marca: recusa.
      await expectState(
        q('update finance_payments set note = null where id = $1', [payment.id]),
        'P0001',
      );
      // Com a marca: a observação não troca por outro texto, o estorno não some, o valor não muda.
      for (const statement of [
        "update finance_payments set note = 'outra' where id = $1",
        'update finance_payments set void_reason = null, voided_at = null where id = $1',
        'update finance_payments set voided_at = now() where id = $1',
        'update finance_payments set cash_cents = cash_cents + 1, principal_cents = principal_cents + 1 where id = $1',
      ]) {
        const error = await expectState(lgpd(statement), 'P0001');
        expect(error.message, statement).toContain('Exclusão LGPD');
      }
      await lgpd(
        "update finance_payments set note = null, void_reason = 'Motivo removido' where id = $1",
      );
      const [kept] = await getDb()
        .select()
        .from(financePayments)
        .where(eq(financePayments.id, payment.id));
      expect(kept).toMatchObject({
        note: null,
        voidReason: 'Motivo removido',
        principalCents: 50_000,
      });
      expect(kept?.voidedAt).not.toBeNull();
    });
  });

  describe('finance_events: só inclusão', () => {
    it('todo UPDATE é recusado, inclusive o que não muda nada, e nenhuma linha sai', async () => {
      const event = await createFinanceEvent();
      for (const statement of [
        'update finance_events set reason = reason where id = $1',
        "update finance_events set actor_label = 'Outra pessoa' where id = $1",
        "update finance_events set after = '{}'::jsonb where id = $1",
      ]) {
        const error = await expectState(q(statement, [event.id]), 'P0001');
        expect(error.message).toContain('finance_events não aceita alteração');
      }
      const error = await expectState(
        q('delete from finance_events where id = $1', [event.id]),
        'P0001',
      );
      expect(error.message).toContain('finance_events não aceita exclusão');
      expect(await count('finance_events', event.id)).toBe(1);
    });

    it('exclusão LGPD (F415-01): só o evento do cliente da marca, uma vez só, perde o client_ulid, o motivo e o autor; o resto fica', async () => {
      const ERASED = '01JTESTECLIENTEEXCLUIDO000';
      const event = await createFinanceEvent({
        clientUlid: ERASED,
        reason: 'Desistiu: Ana Souza',
        actorLabel: 'Ana Souza',
        actorUserUlid: '01JTESTEPESSOADOCLIENTE000',
        source: FinanceEventSource.Portal,
      });
      const other = await createFinanceEvent({
        clientUlid: '01JTESTEOUTROCLIENTE000000',
        reason: 'x',
      });
      const lgpd = (statement: string, id = event.id) =>
        inErasingTransaction(ERASED, statement, [id]);
      // Evento de outro cliente: a marca não alcança.
      const otherError = await expectState(
        lgpd('update finance_events set client_ulid = null, reason = null where id = $1', other.id),
        'P0001',
      );
      expect(otherError.message).toContain('finance_events não aceita alteração');
      // O evento da marca: sem tirar o client_ulid, ou mexendo em outra coluna, recusa.
      for (const statement of [
        "update finance_events set reason = 'Motivo removido' where id = $1",
        "update finance_events set client_ulid = null, event = 'updated' where id = $1",
        "update finance_events set client_ulid = null, after = '{}'::jsonb where id = $1",
        "update finance_events set client_ulid = null, entity_ulid = 'outro' where id = $1",
        "update finance_events set client_ulid = '01JTESTEOUTROCLIENTE000000' where id = $1",
      ]) {
        const error = await expectState(lgpd(statement), 'P0001');
        expect(error.message, statement).toContain('Exclusão LGPD');
      }
      await lgpd(
        "update finance_events set client_ulid = null, reason = 'Motivo removido', actor_label = 'Pessoa do cliente excluído', actor_user_ulid = null where id = $1",
      );
      // Uma vez só: sem o client_ulid, a marca não o alcança mais.
      await expectState(
        lgpd("update finance_events set reason = 'de novo' where id = $1"),
        'P0001',
      );
      const [kept] = await getDb()
        .select()
        .from(financeEvents)
        .where(eq(financeEvents.id, event.id));
      expect(kept).toMatchObject({
        clientUlid: null,
        reason: 'Motivo removido',
        actorLabel: 'Pessoa do cliente excluído',
        actorUserUlid: null,
        event: event.event,
        entityUlid: event.entityUlid,
        after: event.after,
      });
      // E a exclusão de eventos continua recusada, com ou sem a marca.
      await expectState(lgpd('delete from finance_events where id = $1'), 'P0001');
    });

    it('sem client_id: o histórico fica depois da exclusão do cliente, e o DELETE do cliente o desliga dele (gatilho da 0014); o client_erased guarda o ULID e o histórico de outro cliente não muda', async () => {
      const client = await createClient();
      const other = await createClient();
      const event = await createFinanceEvent({
        clientUlid: client.ulid,
        reason: 'Motivo escrito',
        actorLabel: 'Ana Souza',
        actorUserUlid: '01JPESSOADOCLIENTE00000000',
        source: FinanceEventSource.Portal,
      });
      const tombstone = await createFinanceEvent({
        entity: FinanceEventEntity.Client,
        entityUlid: client.ulid,
        clientUlid: client.ulid,
        event: FinanceEventType.ClientErased,
        reason: FINANCE_LGPD_TEXT.eventReason,
      });
      const otherEvent = await createFinanceEvent({ clientUlid: other.ulid, reason: 'Do outro' });
      await getDb().delete(clients).where(eq(clients.id, client.id));
      const rows = new Map(
        (await getDb().select().from(financeEvents)).map((row) => [row.id, row]),
      );
      expect(rows.get(event.id)).toMatchObject({
        clientUlid: null,
        reason: FINANCE_LGPD_TEXT.redactedReason,
        actorLabel: FINANCE_LGPD_TEXT.erasedPersonLabel,
        actorUserUlid: null,
        event: event.event,
        entity: event.entity,
        entityUlid: event.entityUlid,
        after: event.after,
        createdAt: event.createdAt,
      });
      expect(rows.get(tombstone.id)).toMatchObject({
        clientUlid: client.ulid,
        reason: FINANCE_LGPD_TEXT.eventReason,
      });
      expect(rows.get(otherEvent.id)).toMatchObject({ clientUlid: other.ulid, reason: 'Do outro' });
    });

    it('a hora vem do relógio do banco no instante do evento (dois eventos na mesma transação ficam em ordem)', async () => {
      const conn = await getPool().connect();
      try {
        await conn.query('begin');
        for (const label of ['primeiro', 'segundo']) {
          await conn.query(
            `insert into finance_events (entity, event, actor_label, source) values ('entry', 'created', $1, 'painel')`,
            [label],
          );
        }
        await conn.query('commit');
      } finally {
        conn.release();
      }
      // Comparado no banco (microssegundos): o Date do JS só tem milissegundos e empataria. Com
      // `now()` (o início da transação) os dois teriam a mesma hora.
      const { rows } = await q(
        `select actor_label, created_at > lag(created_at) over (order by id) as later
           from finance_events order by created_at, id`,
      );
      expect(rows.map((row: { actor_label: string }) => row.actor_label)).toEqual([
        'primeiro',
        'segundo',
      ]);
      expect(rows[1]?.later).toBe(true);
    });
  });

  it('o TRUNCATE do resetDb passa por cima dos guardas (trigger de linha não dispara)', async () => {
    const entry = await createFinanceEntry();
    await createFinancePayment({ entry });
    await createFinanceEvent();
    await resetDb();
    expect(await count('finance_payments')).toBe(0);
    expect(await count('finance_events')).toBe(0);
    expect(await count('finance_entries')).toBe(0);
  });

  describe('índices únicos (idempotência e numeração)', () => {
    it('um título por fee e competência (o gerador diário não duplica mês); título avulso não entra na regra', async () => {
      const { recurrence } = await createFinanceRecurrence();
      await createFinanceEntry({ clientId: recurrence.clientId, recurrenceId: recurrence.id });
      await expectState(
        createFinanceEntry({ clientId: recurrence.clientId, recurrenceId: recurrence.id }),
        '23505',
      );
      await createFinanceEntry({
        clientId: recurrence.clientId,
        recurrenceId: recurrence.id,
        competence: '2027-02-01',
      });
      await createFinanceEntry({ clientId: recurrence.clientId });
      await createFinanceEntry({ clientId: recurrence.clientId });
    });

    it('uma parcela do orçamento vira um título só, e um orçamento vira um fee só (materialização do F4-8)', async () => {
      const sent = await createSentQuote();
      const installment = sent.installments[0];
      expect(installment).toBeDefined();
      const clientId = sent.quote.clientId;
      await createFinanceEntry({
        clientId,
        quoteId: sent.quote.id,
        quoteInstallmentId: installment?.id,
      });
      await expectState(
        createFinanceEntry({
          clientId,
          quoteId: sent.quote.id,
          quoteInstallmentId: installment?.id,
        }),
        '23505',
      );
      await createFinanceRecurrence({ clientId: clientId ?? undefined, quoteId: sent.quote.id });
      await expectState(
        createFinanceRecurrence({ clientId: clientId ?? undefined, quoteId: sent.quote.id }),
        '23505',
      );
      // Sem orçamento, quantos fees e títulos quiser.
      await createFinanceRecurrence({ clientId: clientId ?? undefined });
      await createFinanceRecurrence({ clientId: clientId ?? undefined });
    });

    it('recebimento idempotente por (título, chave): o duplo clique não grava duas vezes', async () => {
      const entry = await createFinanceEntry();
      const key = randomUUID();
      const first = await createFinancePayment({
        entry,
        principalCents: 10_000,
        settle: false,
        columns: { idempotencyKey: key },
      });
      await expectState(
        createFinancePayment({
          entry,
          principalCents: 10_000,
          settle: false,
          columns: { idempotencyKey: key },
        }),
        '23505',
      );
      // A mesma chave noutro título não colide.
      const other = await createFinanceEntry();
      await createFinancePayment({ entry: other, settle: false, columns: { idempotencyKey: key } });
      expect(first.idempotencyKey).toBe(key);
    });

    it('lembrete único por (título, etapa, vencimento): mudar o vencimento reabre as etapas; contato manual repete à vontade', async () => {
      const entry = await createFinanceEntry();
      await createFinanceCollectionEvent({ entry, columns: reminderEventColumns(-3) });
      await expectState(
        createFinanceCollectionEvent({ entry, columns: reminderEventColumns(-3) }),
        '23505',
      );
      await createFinanceCollectionEvent({ entry, columns: reminderEventColumns(0) });
      await createFinanceCollectionEvent({
        entry,
        columns: reminderEventColumns(-3, '2027-01-20'),
      });
      await createFinanceCollectionEvent({ entry });
      await createFinanceCollectionEvent({ entry });
      expect(
        await getDb()
          .select()
          .from(financeCollectionEvents)
          .where(eq(financeCollectionEvents.entryId, entry.id)),
      ).toHaveLength(5);
    });

    it('código do a receber único, e o par (ano, sequencial) também', async () => {
      const entry = await createFinanceEntry();
      await expectState(
        createFinanceEntry({ code: entry.code, codeYear: 2027, codeSeq: 1 }),
        '23505',
      );
      await expectState(
        createFinanceEntry({ code: '2026/X', codeYear: entry.codeYear, codeSeq: entry.codeSeq }),
        '23505',
      );
    });

    it('número da nota único entre as emitidas; cancelada libera o número (e a chave de acesso)', async () => {
      const invoice = await createFinanceInvoice({ number: '321', accessKey: 'CHAVE321' });
      await expectState(
        createFinanceInvoice({ number: '321', clientId: invoice.clientId }),
        '23505',
      );
      await expectState(
        createFinanceInvoice({ number: '322', accessKey: 'CHAVE321', clientId: invoice.clientId }),
        '23505',
      );
      await getDb()
        .update(financeInvoices)
        .set({ status: 'canceled', canceledAt: new Date(), cancelReason: 'emitida errada' })
        .where(eq(financeInvoices.id, invoice.id));
      await createFinanceInvoice({
        number: '321',
        accessKey: 'CHAVE321',
        clientId: invoice.clientId,
      });
    });

    it('categoria: system_key único e nome único por tipo (sem diferenciar maiúsculas); conta: nome único entre as ativas', async () => {
      const freelancer = await financeCategory('freelancer');
      await expectState(
        q(
          "insert into finance_categories (ulid, name, kind, system_key) values ('01JTESTECATEGORIA000000001', 'Outra', 'expense', 'freelancer')",
        ),
        '23505',
      );
      await expectState(
        q(
          "insert into finance_categories (ulid, name, kind) values ('01JTESTECATEGORIA000000002', 'FREELANCER', 'expense')",
        ),
        '23505',
      );
      // O mesmo nome noutro tipo passa.
      await q(
        "insert into finance_categories (ulid, name, kind) values ('01JTESTECATEGORIA000000003', $1, 'income')",
        [freelancer.name],
      );
      const account = await createFinanceAccount({ name: 'Itaú PJ' });
      await expectState(createFinanceAccount({ name: 'itaú pj' }), '23505');
      await q('update finance_accounts set archived_at = now() where id = $1', [account.id]);
      await createFinanceAccount({ name: 'Itaú PJ' });
    });

    it('o mesmo arquivo (SHA-256) não entra duas vezes no mesmo título', async () => {
      const entry = await createFinanceEntry();
      const file = await createFinanceFile({ entry });
      await expectState(createFinanceFile({ entry, columns: { sha256: file.sha256 } }), '23505');
      const other = await createFinanceEntry();
      await createFinanceFile({ entry: other, columns: { sha256: file.sha256 } });
    });
  });

  describe('chaves estrangeiras e retenção fiscal', () => {
    it('excluir o cliente sem anonimizar o a receber recusa (a exclusão LGPD precisa passar pelo financeiro antes)', async () => {
      const client = await createClient();
      await createFinanceEntry({ clientId: client.id });
      const error = await expectState(q('delete from clients where id = $1', [client.id]), '23514');
      expect(error.message).toContain('finance_entries_client_check');
      expect(await count('clients', client.id)).toBe(1);
    });

    it('com o a receber anonimizado: perfil, fee, links e histórico de cobrança saem; título, recebimento, nota e arquivos ficam sem cliente; o a pagar ligado fica da agência', async () => {
      const client = await createClient();
      const kept = await createFinanceEntry({ clientId: client.id });
      const payment = await createFinancePayment({ entry: kept });
      const invoice = await createFinanceInvoice({ clientId: client.id });
      await getDb()
        .update(financeEntries)
        .set({ invoiceId: invoice.id })
        .where(eq(financeEntries.id, kept.id));
      const invoiceFile = await createFinanceFile({ invoice });
      const receiptFile = await createFinanceFile({ entry: kept });
      await createFinanceChargeLink({ entry: kept });
      await createFinanceCollectionEvent({ entry: kept });
      await createFinanceClientProfile({ clientId: client.id });
      await createFinanceRecurrence({ clientId: client.id });
      const payable = await createFinanceEntry({ direction: 'payable', clientId: client.id });
      // O que `detachClientFinance` (F4-9) faz antes do DELETE: anonimiza o a receber com recebimento.
      await getDb()
        .update(financeEntries)
        .set({ anonymizedAt: new Date(), counterpartyName: 'Cliente excluído', notes: null })
        .where(eq(financeEntries.id, kept.id));

      await getDb().delete(clients).where(eq(clients.id, client.id));

      const [entryAfter] = await getDb()
        .select()
        .from(financeEntries)
        .where(eq(financeEntries.id, kept.id));
      expect(entryAfter).toMatchObject({ clientId: null, invoiceId: invoice.id });
      expect(await count('finance_payments', payment.id)).toBe(1);
      const [invoiceAfter] = await getDb()
        .select()
        .from(financeInvoices)
        .where(eq(financeInvoices.id, invoice.id));
      expect(invoiceAfter?.clientId).toBeNull();
      for (const file of [invoiceFile, receiptFile]) {
        const [after] = await getDb()
          .select()
          .from(financeFiles)
          .where(eq(financeFiles.id, file.id));
        expect(after?.clientId, file.kind).toBeNull();
      }
      const [payableAfter] = await getDb()
        .select()
        .from(financeEntries)
        .where(eq(financeEntries.id, payable.id));
      expect(payableAfter?.clientId).toBeNull();
      expect(await getDb().select().from(financeChargeLinks)).toEqual([]);
      expect(await getDb().select().from(financeCollectionEvents)).toEqual([]);
      expect(await getDb().select().from(financeClientProfiles)).toEqual([]);
      expect(await getDb().select().from(financeRecurrences)).toEqual([]);
    });

    it('excluir o orçamento solta o título e o fee materializados (quote_id e a parcela viram nulos)', async () => {
      // Orçamento numerado só sai pela cascata da exclusão LGPD (C16, gatilho da 0011): aqui, a do
      // contato. O DELETE direto é recusado.
      const lead = await createLead();
      const sent = await createSentQuote({ clientId: null, leadId: lead.id });
      const installment = sent.installments[0];
      const entry = await createFinanceEntry({
        quoteId: sent.quote.id,
        quoteInstallmentId: installment?.id,
      });
      const { recurrence } = await createFinanceRecurrence({
        quoteId: sent.quote.id,
      });
      await expectState(getDb().delete(quotes).where(eq(quotes.id, sent.quote.id)), 'P0001');
      await getDb().delete(commercialLeads).where(eq(commercialLeads.id, lead.id));
      expect(await reloadFinanceEntry(entry.id)).toMatchObject({
        quoteId: null,
        quoteInstallmentId: null,
      });
      const [recurrenceAfter] = await getDb()
        .select()
        .from(financeRecurrences)
        .where(eq(financeRecurrences.id, recurrence.id));
      expect(recurrenceAfter?.quoteId).toBeNull();
    });

    it('categoria em uso não sai (restrict); o fee apagado deixa os títulos dele (recurrence_id nulo)', async () => {
      const entry = await createFinanceEntry();
      await expectState(
        q('delete from finance_categories where id = $1', [entry.categoryId]),
        '23503',
      );
      const { recurrence } = await createFinanceRecurrence();
      const generated = await createFinanceEntry({
        clientId: recurrence.clientId,
        recurrenceId: recurrence.id,
      });
      await getDb().delete(financeRecurrences).where(eq(financeRecurrences.id, recurrence.id));
      expect((await reloadFinanceEntry(generated.id)).recurrenceId).toBeNull();
    });

    it('apagar o título sem recebimento leva os links, o histórico de cobrança e os arquivos dele', async () => {
      const entry = await createFinanceEntry();
      await createFinanceChargeLink({ entry });
      await createFinanceCollectionEvent({ entry });
      await createFinanceFile({ entry });
      await getDb().delete(financeEntries).where(eq(financeEntries.id, entry.id));
      expect(await count('finance_charge_links')).toBe(0);
      expect(await count('finance_collection_events')).toBe(0);
      expect(await count('finance_files')).toBe(0);
    });
  });
});
