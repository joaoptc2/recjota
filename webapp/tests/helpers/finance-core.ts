import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { getDb } from '@/server/db/client';
import { financeEvents } from '@/server/db/schema';
import { addCalendarDays, agencyToday } from '@/shared/rules/agency-time';
import { centsToInput } from '@/shared/rules/money';
import type { FinanceAccountRow, FinanceEntryRow } from './finance';
import { financeCategory } from './finance';

/**
 * Apoio dos testes dos casos de uso do núcleo do financeiro (passos F4-3 e F4-4): entradas de
 * formulário prontas (como a tela mandaria), "hoje" de Recife e a leitura do histórico.
 */

/** "Hoje" de Recife (a data do crédito não pode ser depois disto). */
export function recifeToday(): string {
  return agencyToday(new Date());
}

export function recifeYesterday(): string {
  return addCalendarDays(recifeToday(), -1);
}

/** O ano da numeração (Recife). */
export function codeYear(): number {
  return Number(recifeToday().slice(0, 4));
}

/** "2026/0007" no ano de agora. */
export function codeOf(seq: number): string {
  return `${codeYear()}/${String(seq).padStart(4, '0')}`;
}

export async function expectRejects<T extends Error>(
  promise: Promise<unknown>,
  kind: new (...args: never[]) => T,
): Promise<T> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(kind);
  return error as T;
}

/** Formulário de **Novo a receber** (R$ 1.500,00, jan/2027, vence 10/01/2027). */
export async function receivableInput(
  clientUlid: string,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const category = await financeCategory('producao_foto');
  return {
    direction: 'receivable',
    clientUlid,
    categoryUlid: category.ulid,
    description: 'Gestão de redes — jan/2027',
    amount: '1.500,00',
    competence: '2027-01',
    firstDueOn: '2027-01-10',
    installments: '1',
    clientVisible: 'on',
    ...overrides,
  };
}

/** Formulário de **Novo a pagar** (R$ 800,00, Freelancer). */
export async function payableInput(
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const category = await financeCategory('freelancer');
  return {
    direction: 'payable',
    counterpartyName: 'Fotógrafo parceiro',
    categoryUlid: category.ulid,
    description: 'Diária do fotógrafo',
    amount: '800,00',
    competence: '2027-01',
    firstDueOn: '2027-01-15',
    ...overrides,
  };
}

/** Formulário de **Registrar recebimento** com o saldo inteiro, ontem, no Pix. */
export function paymentInput(
  entry: Pick<FinanceEntryRow, 'ulid' | 'amountCents' | 'paidCents'>,
  account: Pick<FinanceAccountRow, 'ulid'>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    entryUlid: entry.ulid,
    idempotencyKey: randomUUID(),
    expectedPaidCents: String(Number(entry.paidCents)),
    cash: centsToInput(Number(entry.amountCents) - Number(entry.paidCents)),
    paidOn: recifeYesterday(),
    accountUlid: account.ulid,
    method: 'pix',
    ...overrides,
  };
}

/** O histórico (`finance_events`) de um registro, em ordem. */
export async function eventsOf(entityUlid: string) {
  return getDb()
    .select()
    .from(financeEvents)
    .where(eq(financeEvents.entityUlid, entityUlid))
    .orderBy(asc(financeEvents.createdAt), asc(financeEvents.id));
}

/** Todo o histórico, em ordem. */
export async function allFinanceEvents() {
  return getDb().select().from(financeEvents).orderBy(asc(financeEvents.id));
}
