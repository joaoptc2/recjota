import type { FinancePaymentMethod } from '../enums/finance-payment-method';
import type { PaymentMethodHint } from '../enums/payment-method-hint';
import {
  addMonthsToCompetence,
  FINANCE_LIMITS,
  isCalendarDate,
  monthOf,
  recurrenceDueDate,
} from './finance';

/**
 * Do orçamento liberado ao financeiro (ESPEC-FASES-2-4, B16, G.5.6 e H.5; passo F4-8): as regras
 * puras de `materializeReleasedQuote`. Cada parcela da versão aceita com vencimento resolvido vira
 * um título a receber (uma parcela, um título: `finance_entries.quote_installment_id`); a parcela
 * "na entrega" (`on_delivery`) espera em "Parcelas aguardando data" até a agência definir o
 * vencimento; a mensalidade vira **um** fee (`finance_recurrences.quote_id`) a partir do início do
 * contrato. Código puro, testado em `tests/unit/finance/from-quote.test.ts`.
 */

/** Categoria das parcelas do orçamento (serviço único, "Projeto"). O fee usa `fee_mensal`. */
export const QUOTE_INSTALLMENT_CATEGORY_SYSTEM_KEY = 'projeto';

/** Vencimento do fee quando a versão não tem o dia (não acontece: o envio exige o dia, 1 a 28). */
export const QUOTE_FEE_DEFAULT_DUE_DAY = 10;

/** A forma sugerida na parcela do orçamento → a forma de pagamento do título. */
const METHOD_BY_HINT: Readonly<Record<PaymentMethodHint, FinancePaymentMethod>> = Object.freeze({
  pix: 'pix',
  transferencia: 'transfer',
  boleto: 'boleto',
  cartao: 'card',
  pix_automatico: 'pix_automatico',
  outro: 'other',
});

export function financeMethodFromHint(hint: PaymentMethodHint): FinancePaymentMethod {
  return METHOD_BY_HINT[hint];
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max).trimEnd() : clean;
}

/** "Sinal · Orçamento 2026/112" (até 140; o número do orçamento nunca é cortado). */
export function quoteInstallmentDescription(label: string, quoteNumber: string | null): string {
  const suffix = quoteNumber === null ? '' : ` · Orçamento ${quoteNumber}`;
  const room = FINANCE_LIMITS.descriptionMax - suffix.length;
  return `${clip(label, room)}${suffix}`;
}

/** "Fee mensal · Gestão de redes 2027" (até 140). */
export function quoteFeeDescription(title: string): string {
  return clip(`Fee mensal · ${title}`, FINANCE_LIMITS.descriptionMax);
}

/** O rótulo do job no título: o título do orçamento (até 80). */
export function quoteJobLabel(title: string): string | null {
  const label = clip(title, FINANCE_LIMITS.jobLabelMax);
  return label === '' ? null : label;
}

export interface QuoteInstallmentInput {
  installmentId: number;
  seq: number;
  label: string;
  amountCents: number;
  /** `AAAA-MM-DD` resolvido (`resolveInstallmentDueDate`) ou `null` ("na entrega"). */
  dueDate: string | null;
  methodHint: PaymentMethodHint;
}

export interface QuoteEntryPlanItem {
  installmentId: number;
  amountCents: number;
  dueOn: string;
  /** Competência = o mês do vencimento (dia 1). */
  competence: string;
  description: string;
  installmentNumber: number;
  installmentCount: number;
  paymentMethod: FinancePaymentMethod;
}

export interface QuoteEntryPlan {
  /** As parcelas com vencimento, na ordem do plano (os títulos a criar). */
  entries: QuoteEntryPlanItem[];
  /** As "na entrega" (ficam em "Parcelas aguardando data"). */
  pending: number[];
  /** Soma das parcelas: tem de ser o total único da versão aceita. */
  totalCents: number;
}

/**
 * Os títulos das parcelas: um por parcela com vencimento, numerados na ordem do plano ("2 de 3"),
 * com a competência no mês do vencimento. A soma de todas as parcelas (com as "na entrega") é o
 * total único da versão aceita — o comercial já garantiu no envio (`planMatchesTotal`).
 */
export function quoteEntryPlan(
  installments: readonly QuoteInstallmentInput[],
  quoteNumber: string | null,
): QuoteEntryPlan {
  const ordered = [...installments].sort((a, b) => a.seq - b.seq);
  const count = ordered.length;
  const entries: QuoteEntryPlanItem[] = [];
  const pending: number[] = [];
  let totalCents = 0;
  ordered.forEach((installment, index) => {
    if (!Number.isSafeInteger(installment.amountCents) || installment.amountCents <= 0) {
      throw new RangeError(`Parcela ${installment.seq} com valor inválido.`);
    }
    totalCents += installment.amountCents;
    if (installment.dueDate === null) {
      pending.push(installment.installmentId);
      return;
    }
    if (!isCalendarDate(installment.dueDate)) {
      throw new RangeError(`Parcela ${installment.seq} com vencimento inválido.`);
    }
    entries.push(
      quoteEntryItem(installment, installment.dueDate, quoteNumber, {
        number: index + 1,
        count,
      }),
    );
  });
  return { entries, pending, totalCents };
}

/** O título de uma parcela com o vencimento dado (o da regra ou o do **Definir vencimento**). */
export function quoteEntryItem(
  installment: Omit<QuoteInstallmentInput, 'dueDate'>,
  dueOn: string,
  quoteNumber: string | null,
  position: { number: number; count: number },
): QuoteEntryPlanItem {
  return {
    installmentId: installment.installmentId,
    amountCents: installment.amountCents,
    dueOn,
    competence: monthOf(dueOn),
    description: quoteInstallmentDescription(installment.label, quoteNumber),
    installmentNumber: position.number,
    installmentCount: position.count,
    paymentMethod: financeMethodFromHint(installment.methodHint),
  };
}

export interface QuoteFeeItem {
  lineTotalCents: number;
  /** Meses contratados; `null` = sem prazo. */
  months: number | null;
}

export interface QuoteFeePlan {
  /** Primeiro mês cobrado (dia 1). */
  startsOn: string;
  /** Último mês (dia 1) ou `null` (sem fim). */
  endsOn: string | null;
  /** Os valores do fee por mês de início (o primeiro é o de `startsOn`). */
  amounts: Array<{ validFrom: string; amountCents: number }>;
  dueDay: number;
}

/**
 * O fee do orçamento: a soma dos itens mensais, mês a mês, a partir do início do contrato
 * (`terms.deadlines.startDate`) ou do mês seguinte ao aceite (`startMonth`, `AAAA-MM`). Item com
 * prazo (`months`) sai do valor depois do último mês dele; quando todos têm prazo, o fee termina
 * no fim do mais longo. Os degraus viram linhas de `finance_recurrence_amounts`.
 *
 * Nunca retroativo (decisão do F4-8, como "um título não nasce vencido" em G.5.6): o primeiro mês
 * é no mínimo o da liberação e, se o vencimento daquele mês já passou, o seguinte (`releasedOn`).
 * Os meses de antes ficam de fora; o valor e o fim continuam contados do início do contrato.
 * Devolve `null` quando não sobra mês (fee sem valor ou já terminado).
 */
export function quoteFeePlan(input: {
  startMonth: string;
  items: readonly QuoteFeeItem[];
  monthlyDueDay: number | null;
  releasedOn: string;
}): QuoteFeePlan | null {
  const contractStart = `${input.startMonth}-01`;
  if (!isCalendarDate(contractStart) || !isCalendarDate(input.releasedOn)) {
    throw new RangeError('Mês de início ou data da liberação inválidos.');
  }
  const dueDay = input.monthlyDueDay ?? QUOTE_FEE_DEFAULT_DUE_DAY;
  const items = input.items.filter((item) => item.lineTotalCents > 0);
  if (items.length === 0) {
    return null;
  }
  const finiteMonths = [
    ...new Set(items.flatMap((item) => (item.months === null ? [] : [item.months]))),
  ].sort((a, b) => a - b);
  const amountAt = (offset: number) =>
    items
      .filter((item) => item.months === null || item.months > offset)
      .reduce((sum, item) => sum + item.lineTotalCents, 0);

  const steps: Array<{ offset: number; amountCents: number }> = [];
  for (const offset of [0, ...finiteMonths]) {
    const amountCents = amountAt(offset);
    if (amountCents === 0) {
      break;
    }
    if (steps.at(-1)?.amountCents !== amountCents) {
      steps.push({ offset, amountCents });
    }
  }
  const lastMonthOffset = items.some((item) => item.months === null)
    ? null
    : Math.max(...finiteMonths) - 1;

  const releaseMonth = monthOf(input.releasedOn);
  const firstOpenMonth =
    recurrenceDueDate(releaseMonth, dueDay, 0) >= input.releasedOn
      ? releaseMonth
      : addMonthsToCompetence(releaseMonth, 1);
  const startsOn = contractStart >= firstOpenMonth ? contractStart : firstOpenMonth;
  const endsOn =
    lastMonthOffset === null ? null : addMonthsToCompetence(contractStart, lastMonthOffset);
  if (endsOn !== null && endsOn < startsOn) {
    return null;
  }

  const dated = steps.map((step) => ({
    validFrom: addMonthsToCompetence(contractStart, step.offset),
    amountCents: step.amountCents,
  }));
  const current = [...dated].reverse().find((step) => step.validFrom <= startsOn);
  const amounts = [
    { validFrom: startsOn, amountCents: (current ?? dated[0])?.amountCents ?? 0 },
    ...dated.filter((step) => step.validFrom > startsOn),
  ];
  return { startsOn, endsOn, amounts, dueDay };
}

/** Textos do **Definir vencimento** (A receber › "Parcelas aguardando data"). */
export const FROM_QUOTE_MESSAGES = Object.freeze({
  installmentNotFound:
    'Não encontramos esta parcela do orçamento. Atualize a página de A receber e tente de novo.',
  notReleased:
    'Esta parcela ainda não está liberada para cobrança: o orçamento precisa do aceite (ou do contrato assinado). Confira em Comercial.',
  quoteCanceled:
    'Este orçamento foi cancelado: a parcela não vira cobrança. Se o serviço continua, lance um novo a receber.',
  withoutClient:
    'O orçamento ainda é de um contato. Converta o contato em cliente (Comercial → Contatos) e defina o vencimento depois.',
  notOnDelivery:
    'Esta parcela já tem vencimento pelo orçamento e o título dela está em A receber. Abra o título para mudar a data.',
  alreadySet:
    'O vencimento desta parcela já foi definido por outra pessoa. Atualize a página: o título já está em A receber.',
  dueDateSet: (code: string | null) =>
    code === null
      ? 'Vencimento definido. O título já está em A receber.'
      : `Vencimento definido. O título ${code} já está em A receber.`,
});
