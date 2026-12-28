import { addCalendarDays } from './agency-time';
import { formatBrl } from './money';

/**
 * O financeiro na guarda de restauração e na volta ao Laravel (ESPEC-FASES-2-4, A.15 e H.9; passo
 * F4-9): o que o `posts:before-restore` e o `posts:after-restore` imprimem, o adiamento dos
 * lembretes e a recusa do `posts:laravel-rollback`. Código puro.
 *
 * Com o banco de volta a um ponto anterior, o que aconteceu no financeiro depois dele some: o
 * recebimento registrado (o título volta "em aberto", a régua voltaria a cobrar quem já pagou), o
 * título criado e o estorno feito. A lista guarda só ULIDs; o before-restore imprime os detalhes
 * (código, cliente, valor), e o after-restore adia os lembretes dos títulos recebidos, desativa os
 * links de cobrança deles e lista o que lançar, registrar ou estornar de novo.
 */

/** Dias de adiamento da régua dos títulos recebidos depois do ponto (H.9). */
export const FINANCE_RESTORE_SNOOZE_DAYS = 7;

/** O novo `reminders_snoozed_until`: hoje + 7, sem encurtar um adiamento maior que já havia. */
export function restoreSnoozedUntil(today: string, current: string | null): string {
  const proposed = addCalendarDays(today, FINANCE_RESTORE_SNOOZE_DAYS);
  return current !== null && current > proposed ? current : proposed;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "13/01/2027" a partir de "2027-01-13". */
function dayLabel(date: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`
    : date;
}

export interface FinanceRestoreEntryLine {
  ulid: string;
  code: string | null;
  party: string | null;
}

/** "2026/0123 (Clínica Sol)", ou o ULID quando o título não tem código (a pagar). */
export function financeEntryLabel(entry: FinanceRestoreEntryLine): string {
  const label = entry.code ?? entry.ulid;
  return entry.party ? `${label} (${entry.party})` : label;
}

/** Linha do `posts:before-restore`: título recebido depois do ponto. */
export function settledBeforeLine(entry: FinanceRestoreEntryLine & { receivedCents: number }) {
  return `${entry.ulid}  ${financeEntryLabel(entry)}  recebido depois do ponto: ${formatBrl(entry.receivedCents)}`;
}

/** Linha do `posts:before-restore`: título criado depois do ponto. */
export function createdBeforeLine(
  entry: FinanceRestoreEntryLine & { amountCents: number; dueOn: string; payable: boolean },
) {
  return `${entry.ulid}  ${financeEntryLabel(entry)}  ${entry.payable ? 'a pagar' : 'a receber'} de ${formatBrl(entry.amountCents)}, vence em ${dayLabel(entry.dueOn)}`;
}

/** Linha do `posts:before-restore` e do after: recebimento estornado depois do ponto. */
export function voidedLine(
  payment: { ulid: string; principalCents: number; paidOn: string },
  entry: FinanceRestoreEntryLine,
) {
  return `${payment.ulid}  ${financeEntryLabel(entry)}  recebimento de ${formatBrl(payment.principalCents)} em ${dayLabel(payment.paidOn)}`;
}

export const FINANCE_RESTORE_TEXT = Object.freeze({
  beforeHeading: 'Financeiro:',
  settled: (count: number) =>
    `${plural(count, 'título recebido', 'títulos recebidos')} depois do ponto (o recebimento some com o banco: o posts:after-restore adia os lembretes deles por ${FINANCE_RESTORE_SNOOZE_DAYS} dias, desativa os links de cobrança e lista para registrar de novo).`,
  created: (count: number) =>
    `${plural(count, 'título criado', 'títulos criados')} depois do ponto (somem com o banco: guarde esta lista e lance de novo pelo painel depois da restauração).`,
  voided: (count: number) =>
    `${plural(count, 'recebimento estornado', 'recebimentos estornados')} depois do ponto (com o banco, o recebimento volta a valer: o posts:after-restore lista para estornar de novo).`,
  afterSettled: `Registre de novo estes recebimentos (o banco voltou sem eles). Os lembretes deles ficam adiados por ${FINANCE_RESTORE_SNOOZE_DAYS} dias e os links de cobrança foram desativados (reenvie pela folha Cobrar, se ainda faltar algo):`,
  afterCreated:
    'Lance de novo estes títulos, criados depois do ponto (não existem no banco restaurado; o código, o cliente e o valor estão na saída do posts:before-restore):',
  afterVoided:
    'Estorne de novo estes recebimentos (o estorno foi feito depois do ponto e o banco voltou sem ele):',
  linksRevoked: (count: number) =>
    `${plural(count, 'link de cobrança desativado', 'links de cobrança desativados')} (o banco voltaria a abri-los; reenvie pela folha Cobrar o que ainda precisar ser cobrado).`,
  /**
   * O `posts:laravel-rollback` com financeiro e sem `--aceito-perder-financeiro`. `cli` é o começo
   * do comando da CLI no servidor (`docker compose run … cli.js`).
   */
  rollbackRefused: (entries: number, payments: number, cli: string) =>
    `O financeiro só existe no sistema novo: com a volta ao Laravel, ele sai do ar (${plural(entries, 'título', 'títulos')} e ${plural(payments, 'recebimento', 'recebimentos')} ficam só no banco novo, com os fees, as notas e os links de cobrança). Nada foi gerado. Exporte antes o que precisar (${cli} finance:export --de=AAAA-MM-DD --ate=AAAA-MM-DD --tipo=titulos > financeiro-titulos.csv, e o mesmo com --tipo=movimentos) e rode de novo com --aceito-perder-financeiro.`,
  /** O aviso quando a pessoa aceitou. */
  rollbackAccepted: (entries: number, payments: number) =>
    `O financeiro sai do ar com a volta (${plural(entries, 'título', 'títulos')} e ${plural(payments, 'recebimento', 'recebimentos')} ficam só no banco novo): confirmado com --aceito-perder-financeiro.`,
});
