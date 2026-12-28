import type { InstallmentDueKind } from '../../enums/installment-due-kind';
import type { InstallmentKind } from '../../enums/installment-kind';
import type { PaymentMethodHint } from '../../enums/payment-method-hint';
import { addCalendarDays, agencyToday } from '../agency-time';
import { applyBpsHalfUp, BPS_HUNDRED_PERCENT, formatBrl } from '../money';

/**
 * Plano de pagamento do orçamento (ESPEC-FASES-2-4, G.2.2 item 3 e G.5.6). As parcelas são
 * relacionais e imutáveis depois do envio (`quote_installments`): a Fase 4 cria a cobrança a
 * partir delas. O percentual digitado na tela vira centavos aqui, com o resto na última parcela:
 * a soma é sempre igual ao total. Código puro.
 */

export const PAYMENT_PLAN_PRESETS = Object.freeze([
  'a_vista',
  'sinal_entrega',
  'tres_mensais',
  'personalizado',
] as const);
export type PaymentPlanPreset = (typeof PAYMENT_PLAN_PRESETS)[number];

export const PAYMENT_PLAN_PRESET_LABELS: Readonly<Record<PaymentPlanPreset, string>> =
  Object.freeze({
    a_vista: 'À vista na aprovação',
    sinal_entrega: '50% sinal + 50% na entrega',
    tres_mensais: '3x mensais',
    personalizado: 'Personalizar',
  });

/** Uma parcela como o editor e o servidor a montam (a linha de `quote_installments`). */
export interface InstallmentDraft {
  seq: number;
  label: string;
  kind: InstallmentKind;
  amountCents: number;
  dueKind: InstallmentDueKind;
  /** Dias depois do aceite (`days_after_acceptance`). */
  dueDays: number | null;
  /** Data fixa `AAAA-MM-DD` (`fixed_date`). */
  dueDate: string | null;
  /** Marco da entrega (`on_delivery`), como "entrega final". */
  milestoneLabel: string | null;
  methodHint: PaymentMethodHint;
}

/** "Parcela 2 de 3". */
export function installmentLabel(position: number, count: number): string {
  return `Parcela ${position} de ${count}`;
}

/**
 * Divide o total pelas fatias em pontos-base, meio para cima, com o resto na última: [5000, 5000]
 * de R$ 100,01 → R$ 50,01 + R$ 50,00. A última fatia não é usada (recebe o que sobra); as
 * anteriores não podem passar de 100%.
 */
export function splitByShares(totalCents: number, sharesBps: readonly number[]): number[] {
  if (sharesBps.length === 0) {
    return [];
  }
  const head = sharesBps.slice(0, -1);
  const headSum = head.reduce((sum, share) => sum + share, 0);
  if (
    head.some((share) => !Number.isInteger(share) || share < 0) ||
    headSum > BPS_HUNDRED_PERCENT
  ) {
    throw new RangeError('As fatias do plano passam de 100% do total.');
  }
  const amounts = head.map((share) => applyBpsHalfUp(totalCents, share));
  const used = amounts.reduce((sum, amount) => sum + amount, 0);
  if (used > totalCents) {
    throw new RangeError('As fatias do plano passam do total.');
  }
  return [...amounts, totalCents - used];
}

/** Divide em `count` partes iguais (com o resto na última): 3x de R$ 100,00 = 33,33 + 33,33 + 33,34. */
export function splitEvenly(totalCents: number, count: number): number[] {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`Número de parcelas inválido: ${count}.`);
  }
  const base = Math.floor(totalCents / count);
  return Array.from({ length: count }, (_, index) =>
    index === count - 1 ? totalCents - base * (count - 1) : base,
  );
}

function draft(
  seq: number,
  label: string,
  kind: InstallmentKind,
  amountCents: number,
  due: Pick<InstallmentDraft, 'dueKind' | 'dueDays' | 'dueDate' | 'milestoneLabel'>,
  methodHint: PaymentMethodHint,
): InstallmentDraft {
  return { seq, label, kind, amountCents, ...due, methodHint };
}

const ON_ACCEPTANCE = Object.freeze({
  dueKind: 'on_acceptance' as const,
  dueDays: null,
  dueDate: null,
  milestoneLabel: null,
});

/**
 * Parcelas de um plano pronto para o total dos itens únicos. Total zero (só fee mensal) não tem
 * parcela; "Personalizar" devolve lista vazia (a tela monta à mão).
 */
export function installmentsFromPreset(
  preset: PaymentPlanPreset,
  totalOnceCents: number,
  methodHint: PaymentMethodHint = 'pix',
): InstallmentDraft[] {
  if (totalOnceCents <= 0 || preset === 'personalizado') {
    return [];
  }
  switch (preset) {
    case 'a_vista':
      return [
        draft(1, 'À vista na aprovação', 'parcela', totalOnceCents, ON_ACCEPTANCE, methodHint),
      ];
    case 'sinal_entrega': {
      const [sinal, saldo] = splitByShares(totalOnceCents, [5000, 5000]) as [number, number];
      return [
        draft(1, 'Sinal', 'sinal', sinal, ON_ACCEPTANCE, methodHint),
        draft(
          2,
          'Saldo na entrega',
          'saldo',
          saldo,
          { dueKind: 'on_delivery', dueDays: null, dueDate: null, milestoneLabel: 'entrega final' },
          methodHint,
        ),
      ].filter((installment) => installment.amountCents > 0);
    }
    case 'tres_mensais':
      return splitEvenly(totalOnceCents, 3)
        .map((amount, index) =>
          draft(
            index + 1,
            installmentLabel(index + 1, 3),
            'parcela',
            amount,
            index === 0
              ? ON_ACCEPTANCE
              : {
                  dueKind: 'days_after_acceptance',
                  dueDays: 30 * index,
                  dueDate: null,
                  milestoneLabel: null,
                },
            methodHint,
          ),
        )
        .filter((installment) => installment.amountCents > 0);
  }
}

/** Soma das parcelas. */
export function installmentsTotal(
  installments: readonly Pick<InstallmentDraft, 'amountCents'>[],
): number {
  return installments.reduce((sum, installment) => sum + installment.amountCents, 0);
}

/** O plano fecha o total? (Sem parcelas, só fecha um total zero.) */
export function planMatchesTotal(
  installments: readonly Pick<InstallmentDraft, 'amountCents'>[],
  totalOnceCents: number,
): boolean {
  return installmentsTotal(installments) === totalOnceCents;
}

/** "O plano de pagamento soma R$ 8.000,00, mas o total é R$ 8.400,00. …" */
export function planMismatchMessage(sumCents: number, totalCents: number): string {
  return `O plano de pagamento soma ${formatBrl(sumCents)}, mas o total é ${formatBrl(totalCents)}. Ajuste as parcelas para fechar o total.`;
}

/**
 * Vencimento da parcela no calendário da agência (G.5.6), para a Fase 4:
 *
 * - `on_acceptance` → a data do aceite em Recife (um aceite às 23:30 de Recife já é o dia seguinte
 *   em UTC, mas vence no dia de Recife);
 * - `days_after_acceptance` → a data do aceite + N dias corridos;
 * - `fixed_date` → a data digitada;
 * - `on_delivery` → `null` (a agência informa a entrega).
 *
 * Com `signedAt` (contrato exigido), as duas primeiras nunca vencem antes da data da assinatura:
 * a cobrança só é liberada quando o contrato fecha (B16), e um título não pode nascer vencido.
 */
export function resolveInstallmentDueDate(
  installment: Pick<InstallmentDraft, 'dueKind' | 'dueDays' | 'dueDate'>,
  moments: { acceptedAt: Date; signedAt?: Date | null },
): string | null {
  const acceptedOn = agencyToday(moments.acceptedAt);
  let due: string;
  switch (installment.dueKind) {
    case 'on_delivery':
      return null;
    case 'fixed_date':
      if (installment.dueDate === null) {
        throw new RangeError('Parcela de data fixa sem a data.');
      }
      return installment.dueDate;
    case 'on_acceptance':
      due = acceptedOn;
      break;
    case 'days_after_acceptance':
      if (installment.dueDays === null || installment.dueDays < 0) {
        throw new RangeError('Parcela "dias após o aceite" sem o número de dias.');
      }
      due = addCalendarDays(acceptedOn, installment.dueDays);
      break;
  }
  if (moments.signedAt) {
    const signedOn = agencyToday(moments.signedAt);
    return signedOn > due ? signedOn : due;
  }
  return due;
}
