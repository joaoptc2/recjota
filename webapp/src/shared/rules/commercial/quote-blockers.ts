import type { BillingKind } from '../../enums/billing-kind';
import { isValidCnpj } from '../br-document';
import { conditionBody, type QuoteCondition } from './conditions';
import type { PartySnapshot } from './party';
import { installmentsTotal, planMismatchMessage } from './payment-plan';
import { QUOTE_VALIDITY } from './validity';

/**
 * Bloqueios do envio do orçamento (ESPEC-FASES-2-4, G.1 E4 e G.2.2 item 4; CDC, art. 39, XII, e
 * art. 40): sem itens discriminados, revisões, prazos, exclusões, plano que feche o total, multa e
 * juros, validade e dados da contratada, o orçamento não sai. A tela "Revisar e enviar" mostra a
 * lista e cada pendência leva ao campo (`field`); o servidor recusa o envio com a mesma lista
 * (422). Código puro: os textos são exatamente os da especificação.
 */

export const QUOTE_BLOCKER_MESSAGES = Object.freeze({
  noItems:
    'O orçamento está sem itens. Adicione ao menos um serviço do catálogo ou um item em branco.',
  contratante:
    'Falta o nome do contratante. Preencha quem contrata (nome completo ou razão social).',
  validity: 'Falta a validade do orçamento. Defina até quando o preço vale.',
  deadlines:
    "Faltam os prazos de entrega. Diga em quantos dias úteis cada entrega sai, ou escreva 'a combinar na pauta' no bloco Prazos.",
  exclusions:
    "Faltam as exclusões. Liste o que não está incluído (ex.: impulsionamento pago, figurino) no bloco Não inclui, ou escreva 'Não se aplica'.",
  revisions:
    'Falta o número de revisões. Diga quantas rodadas cada peça inclui, no item ou no bloco Revisões.',
  lateFees: 'Falta multa e juros no bloco Pagamento. Use o texto sugerido ou escreva os seus.',
  itemDescription: (name: string) =>
    `O item '${name}' está sem descrição. Diga o que está incluído (horas, equipe, locações).`,
  monthlyDueDay: 'Há fee mensal sem dia de vencimento. Escolha o dia do mês (1 a 28).',
  contratada: (missing: string) =>
    `Faltam os dados da contratada (${missing}). Peça a um proprietário para preencher em Configurações → Comercial.`,
  recipientEmail:
    'Falta o e-mail de quem vai receber. O link de aceite e o comprovante vão para ele.',
});

export type QuoteBlockerCode =
  | 'no_items'
  | 'contratante'
  | 'item_description'
  | 'revisions'
  | 'deadlines'
  | 'payment_plan'
  | 'monthly_due_day'
  | 'exclusions'
  | 'late_fees'
  | 'validity'
  | 'contratada'
  | 'recipient_email';

export interface QuoteBlocker {
  code: QuoteBlockerCode;
  /** Campo do editor que a pendência abre (âncora). */
  field: string;
  message: string;
}

export interface QuoteBlockerItem {
  name: string;
  description: string;
  billing: BillingKind;
  includedRevisionRounds: number | null;
  deliveryBusinessDays: number | null;
}

export interface QuoteBlockerInput {
  contratante: Pick<PartySnapshot, 'name'> | null;
  items: readonly QuoteBlockerItem[];
  conditions: readonly Pick<QuoteCondition, 'key' | 'body'>[];
  installments: readonly { amountCents: number }[];
  totalOnceCents: number;
  monthlyDueDay: number | null;
  validDays: number | null;
  contratada: ContratadaRequired | null;
  /** Só no envio (o editor não tem os destinatários ainda). */
  recipients?: readonly { email: string | null }[] | null;
}

/** Os dados da contratada que o documento precisa (o orçamento e o contrato). */
export interface ContratadaRequired {
  legalName: string | null;
  document: string | null;
}

/**
 * O que falta na contratada para o documento sair, na ordem da mensagem ("razão social", "CNPJ"):
 * razão social em branco ou CNPJ em branco/inválido (o CNPJ nasce em branco nas configurações e o
 * dono cadastra depois). Lista vazia = completa.
 */
export function contratadaMissing(contratada: ContratadaRequired | null): string[] {
  const missing: string[] = [];
  if ((contratada?.legalName ?? '').trim() === '') {
    missing.push('razão social');
  }
  if (!isValidCnpj(contratada?.document ?? '')) {
    missing.push('CNPJ');
  }
  return missing;
}

/**
 * A pendência da contratada, igual no envio do orçamento e no do contrato (campo `contratada`,
 * texto de `QUOTE_BLOCKER_MESSAGES.contratada`); completa = `null`.
 */
export function contratadaBlocker(
  contratada: ContratadaRequired | null,
): { field: 'contratada'; message: string } | null {
  const missing = contratadaMissing(contratada);
  return missing.length === 0
    ? null
    : { field: 'contratada', message: QUOTE_BLOCKER_MESSAGES.contratada(missing.join(' e ')) };
}

function validValidity(days: number | null): boolean {
  return (
    days !== null &&
    Number.isInteger(days) &&
    days >= QUOTE_VALIDITY.minDays &&
    days <= QUOTE_VALIDITY.maxDays
  );
}

/**
 * As pendências que impedem o envio, na ordem do editor (contratante, itens, condições, plano,
 * validade, contratada, destinatários). Lista vazia = pode enviar.
 */
export function quoteSendBlockers(input: QuoteBlockerInput): QuoteBlocker[] {
  const blockers: QuoteBlocker[] = [];
  const add = (code: QuoteBlockerCode, field: string, message: string) =>
    blockers.push({ code, field, message });

  if (input.contratante === null || input.contratante.name.trim() === '') {
    add('contratante', 'contratante', QUOTE_BLOCKER_MESSAGES.contratante);
  }

  if (input.items.length === 0) {
    add('no_items', 'items', QUOTE_BLOCKER_MESSAGES.noItems);
  }
  input.items.forEach((item, index) => {
    if (item.description.trim() === '') {
      add(
        'item_description',
        `items.${index}.description`,
        QUOTE_BLOCKER_MESSAGES.itemDescription(item.name.trim() || `Item ${index + 1}`),
      );
    }
  });

  const everyItemHasRounds =
    input.items.length > 0 && input.items.every((item) => item.includedRevisionRounds !== null);
  if (!everyItemHasRounds && conditionBody(input.conditions, 'revisoes') === '') {
    add('revisions', 'conditions.revisoes', QUOTE_BLOCKER_MESSAGES.revisions);
  }

  const everyItemHasDeadline =
    input.items.length > 0 && input.items.every((item) => item.deliveryBusinessDays !== null);
  if (!everyItemHasDeadline && conditionBody(input.conditions, 'prazos') === '') {
    add('deadlines', 'conditions.prazos', QUOTE_BLOCKER_MESSAGES.deadlines);
  }

  const planSum = installmentsTotal(input.installments);
  if (planSum !== input.totalOnceCents) {
    add('payment_plan', 'installments', planMismatchMessage(planSum, input.totalOnceCents));
  }

  const hasMonthly = input.items.some((item) => item.billing === 'monthly');
  if (
    hasMonthly &&
    (input.monthlyDueDay === null || input.monthlyDueDay < 1 || input.monthlyDueDay > 28)
  ) {
    add('monthly_due_day', 'monthlyDueDay', QUOTE_BLOCKER_MESSAGES.monthlyDueDay);
  }

  if (conditionBody(input.conditions, 'nao_inclui') === '') {
    add('exclusions', 'conditions.nao_inclui', QUOTE_BLOCKER_MESSAGES.exclusions);
  }

  const payment = conditionBody(input.conditions, 'pagamento').toLowerCase();
  if (!payment.includes('multa') || !payment.includes('juros')) {
    add('late_fees', 'conditions.pagamento', QUOTE_BLOCKER_MESSAGES.lateFees);
  }

  if (!validValidity(input.validDays)) {
    add('validity', 'validDays', QUOTE_BLOCKER_MESSAGES.validity);
  }

  const contratada = contratadaBlocker(input.contratada);
  if (contratada !== null) {
    add('contratada', contratada.field, contratada.message);
  }

  if (
    input.recipients !== undefined &&
    input.recipients !== null &&
    (input.recipients.length === 0 ||
      input.recipients.some((recipient) => (recipient.email ?? '').trim() === ''))
  ) {
    add('recipient_email', 'recipients', QUOTE_BLOCKER_MESSAGES.recipientEmail);
  }

  return blockers;
}
