import { FinanceRecurrenceStatus } from '../enums/finance-recurrence-status';
import { competenceLabel } from '../finance-view';
import {
  addMonthsToCompetence,
  adjustedAmount,
  amountFor,
  FINANCE_LIMITS,
  FINANCE_MESSAGES,
  monthOf,
  type RecurrenceAmount,
  recurrenceCompetencesDue,
  recurrenceDueDate,
} from './finance';
import { formatBrl } from './money';

/**
 * Fee mensal (ESPEC-FASES-2-4, H.2.2-B, H.3.2 e H.5; passo F4-5; decisão F-D16): o plano do gerador
 * (quais meses saem agora, com que valor e vencimento), a prévia do formulário, o reajuste e o
 * encerramento. Código puro (servidor e navegador): o caso de uso do fee e a rotina diária chamam
 * as mesmas funções, e a prévia do formulário ("Vão ser criadas agora: …") é o mesmo plano em modo
 * seco. Datas `AAAA-MM-DD` no calendário de Recife; competência sempre no dia 1; dinheiro em
 * centavos.
 *
 * Padrões (F-D16): gera 2 meses à frente; dia 31 (ou 29 e 30) nos meses curtos = último dia; vence
 * no mês do serviço; pausa não gera retroativo (ao retomar, o cursor pula para o mês atual).
 */

// ---------------------------------------------------------------------------
// Plano do gerador

export interface RecurrencePlanInput {
  status: FinanceRecurrenceStatus;
  /** Cursor: a próxima competência ainda não gerada (dia 1). */
  nextCompetence: string;
  endsOn: string | null;
  monthsAhead: number;
  dueDay: number;
  dueMonthOffset: number;
  amounts: readonly RecurrenceAmount[];
  /** "Hoje" da agência (Recife). */
  today: string;
  /**
   * Gera até este mês, ignorando a janela de meses à frente (só o **Encerrar fee** usa: a última
   * parcela precisa existir). Nunca passa do último mês do fee.
   */
  until?: string;
}

export interface RecurrencePlanItem {
  competence: string;
  dueOn: string;
  amountCents: number;
}

export interface RecurrencePlan {
  items: RecurrencePlanItem[];
  /** O cursor depois do plano (igual ao de entrada quando nada sai). */
  nextCompetence: string;
}

/**
 * Os meses que o gerador cria agora (H.5): do cursor até `min(mês de hoje + meses à frente, último
 * mês)`, só com o fee ativo, cada um com o valor vigente na competência (`amountFor`) e o
 * vencimento do mês (`recurrenceDueDate`, 31 → último dia). Para no primeiro mês sem valor (não
 * acontece com o fee gravado pelo caso de uso: a primeira linha de valor é a do primeiro mês).
 */
export function recurrencePlan(input: RecurrencePlanInput): RecurrencePlan {
  const competences =
    input.until === undefined
      ? recurrenceCompetencesDue({
          status: input.status,
          nextCompetence: input.nextCompetence,
          endsOn: input.endsOn,
          monthsAhead: input.monthsAhead,
          today: input.today,
        })
      : competencesUntil(input);
  const items: RecurrencePlanItem[] = [];
  for (const competence of competences) {
    const amountCents = amountFor(input.amounts, competence);
    if (amountCents === null) {
      break;
    }
    items.push({
      competence,
      dueOn: recurrenceDueDate(competence, input.dueDay, input.dueMonthOffset),
      amountCents,
    });
  }
  const last = items.at(-1);
  return {
    items,
    nextCompetence:
      last === undefined
        ? monthOf(input.nextCompetence)
        : addMonthsToCompetence(last.competence, 1),
  };
}

function competencesUntil(input: RecurrencePlanInput): string[] {
  if (!FinanceRecurrenceStatus.generates(input.status) || input.until === undefined) {
    return [];
  }
  const limit =
    input.endsOn === null ? monthOf(input.until) : minMonth(monthOf(input.until), input.endsOn);
  const result: string[] = [];
  for (
    let competence = monthOf(input.nextCompetence);
    competence <= limit;
    competence = addMonthsToCompetence(competence, 1)
  ) {
    result.push(competence);
  }
  return result;
}

function minMonth(a: string, b: string): string {
  return a <= b ? a : b;
}

/**
 * Prévia do formulário **Novo fee mensal** (H.2.2-B): o mesmo plano, para um fee que ainda não
 * existe (cursor no primeiro mês, um valor só).
 */
export function recurrencePreview(input: {
  startsOn: string;
  endsOn: string | null;
  monthsAhead: number;
  dueDay: number;
  dueMonthOffset: number;
  amountCents: number;
  today: string;
}): RecurrencePlanItem[] {
  return recurrencePlan({
    status: FinanceRecurrenceStatus.Active,
    nextCompetence: input.startsOn,
    endsOn: input.endsOn,
    monthsAhead: input.monthsAhead,
    dueDay: input.dueDay,
    dueMonthOffset: input.dueMonthOffset,
    amounts: [{ validFrom: monthOf(input.startsOn), amountCents: input.amountCents }],
    today: input.today,
  }).items;
}

/**
 * A descrição da parcela do fee: "Gestão de redes — jan/2027" (o que o cliente vê no portal e no
 * link, H.2.6). Cabe nos 140 caracteres da descrição: o começo é cortado se preciso.
 */
export function recurrenceEntryDescription(description: string, competence: string): string {
  const suffix = ` — ${competenceLabel(competence)}`;
  const room = FINANCE_LIMITS.descriptionMax - suffix.length;
  const base = description.trim();
  const cut = base.length > room ? base.slice(0, room).trimEnd() : base;
  return `${cut}${suffix}`;
}

// ---------------------------------------------------------------------------
// Reajuste

export interface AdjustableEntry {
  id: number;
  competence: string;
  status: 'open' | 'paid' | 'canceled';
  amountCents: number;
  paidCents: number;
}

export type AdjustmentPlan =
  | {
      ok: true;
      /** O valor vigente no mês do reajuste antes dele (base do percentual). */
      baseCents: number;
      newCents: number;
      /** As linhas de valor depois do reajuste (a do mês substitui uma que já existia). */
      amounts: RecurrenceAmount[];
      /** Títulos em aberto e sem recebimento que mudam de valor. */
      updates: Array<{ id: number; fromCents: number; toCents: number }>;
      /** Títulos em aberto com recebimento parcial: ficam como estão e aparecem na confirmação. */
      keptPartial: number[];
    }
  | { ok: false; problem: 'before_start' | 'no_amount' | 'too_high' | 'same_amount' };

/**
 * **Aplicar reajuste** (H.5): nova linha de valor a partir de `validFrom` (por percentual sobre o
 * valor vigente naquele mês, ou por valor novo); os títulos **em aberto e sem recebimento** a
 * partir de `validFrom` passam ao valor vigente em cada competência (um reajuste posterior já
 * gravado continua valendo depois dele); os com recebimento parcial, os pagos e os cancelados não
 * mudam.
 */
export function adjustmentPlan(input: {
  startsOn: string;
  amounts: readonly RecurrenceAmount[];
  validFrom: string;
  percentBps: number | null;
  newAmountCents: number | null;
  entries: readonly AdjustableEntry[];
}): AdjustmentPlan {
  const validFrom = monthOf(input.validFrom);
  if (validFrom < monthOf(input.startsOn)) {
    return { ok: false, problem: 'before_start' };
  }
  const baseCents = amountFor(input.amounts, validFrom);
  if (baseCents === null) {
    return { ok: false, problem: 'no_amount' };
  }
  const newCents =
    input.percentBps !== null
      ? adjustedAmount(baseCents, input.percentBps)
      : (input.newAmountCents ?? baseCents);
  if (newCents > FINANCE_LIMITS.amountMaxCents) {
    return { ok: false, problem: 'too_high' };
  }
  if (newCents === baseCents && input.amounts.some((amount) => amount.validFrom === validFrom)) {
    return { ok: false, problem: 'same_amount' };
  }
  const amounts = [
    ...input.amounts.filter((amount) => amount.validFrom !== validFrom),
    { validFrom, amountCents: newCents },
  ].sort((a, b) => (a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : 0));
  const updates: Array<{ id: number; fromCents: number; toCents: number }> = [];
  const keptPartial: number[] = [];
  for (const entry of input.entries) {
    if (entry.status !== 'open' || entry.competence < validFrom) {
      continue;
    }
    if (entry.paidCents > 0) {
      keptPartial.push(entry.id);
      continue;
    }
    const target = amountFor(amounts, entry.competence);
    if (target !== null && target !== entry.amountCents) {
      updates.push({ id: entry.id, fromCents: entry.amountCents, toCents: target });
    }
  }
  return { ok: true, baseCents, newCents, amounts, updates, keptPartial };
}

// ---------------------------------------------------------------------------
// Encerramento

export interface EndableEntry {
  id: number;
  competence: string;
  status: 'open' | 'paid' | 'canceled';
}

export type EndPlan =
  | {
      ok: true;
      lastCompetence: string;
      /** Gerar as parcelas que faltam até o último mês (só com o fee ativo). */
      generateUntil: string | null;
      /** Os títulos em aberto depois do último mês que saem cancelados (com a caixa marcada). */
      cancel: number[];
      /** Os títulos em aberto depois do último mês que ficam (caixa desmarcada). */
      keep: number[];
    }
  | { ok: false; problem: 'before_start' | 'too_far' };

/** Até quantos meses à frente o último mês do **Encerrar fee** pode ir (as parcelas saem já). */
export const RECURRENCE_END_MAX_MONTHS_AHEAD = 24;

/**
 * **Encerrar fee** (H.2.2-B e H.5, `endRecurrence(lastCompetence, cancelOpenAfter)`): o fee para de
 * gerar e a última parcela é a do mês escolhido. Se esse mês ainda não foi gerado (fee ativo), as
 * parcelas que faltam até ele saem agora (a última parcela sempre existe); depois dele, os títulos
 * em aberto saem cancelados quando a caixa "Cancelar também as parcelas em aberto depois de {mês}?"
 * vem marcada — com recebimento parcial, cancela o saldo (o recebido fica).
 */
export function endPlan(input: {
  status: FinanceRecurrenceStatus;
  startsOn: string;
  nextCompetence: string;
  lastCompetence: string;
  today: string;
  cancelOpenAfter: boolean;
  entries: readonly EndableEntry[];
}): EndPlan {
  const last = monthOf(input.lastCompetence);
  if (last < monthOf(input.startsOn)) {
    return { ok: false, problem: 'before_start' };
  }
  if (last > addMonthsToCompetence(monthOf(input.today), RECURRENCE_END_MAX_MONTHS_AHEAD)) {
    return { ok: false, problem: 'too_far' };
  }
  const after = input.entries.filter((entry) => entry.status === 'open' && entry.competence > last);
  return {
    ok: true,
    lastCompetence: last,
    generateUntil:
      FinanceRecurrenceStatus.generates(input.status) && last >= monthOf(input.nextCompetence)
        ? last
        : null,
    cancel: input.cancelOpenAfter ? after.map((entry) => entry.id) : [],
    keep: input.cancelOpenAfter ? [] : after.map((entry) => entry.id),
  };
}

// ---------------------------------------------------------------------------
// Textos (o que aconteceu e o que fazer)

export const RECURRENCE_MESSAGES = Object.freeze({
  notFound:
    'Fee não encontrado. Ele pode ter sido apagado junto com o cliente. Volte à lista de fees e confira.',
  categoryNotIncome: (name: string) =>
    `A categoria "${name}" não é de receita e não pode ser usada num fee. Escolha uma categoria de receita, como "Fee mensal".`,
  clientNotFound: 'Escolha o cliente do fee na lista.',
  staleForm:
    'Este fee mudou enquanto você editava (outra pessoa mexeu nele ou a rotina gerou uma parcela). Atualize a página para ver os dados de agora e tente de novo.',
  ended: 'Este fee já foi encerrado. Para voltar a cobrar, crie um fee novo.',
  alreadyPaused: 'Este fee já está pausado. Atualize a página para ver a situação atual.',
  notPaused: 'Este fee não está pausado. Atualize a página para ver a situação atual.',
  paused:
    'Fee pausado. Nenhuma parcela nova sai enquanto ele estiver pausado; as que já estão em A receber continuam lá.',
  resumed: (count: number) =>
    count === 0
      ? 'Fee retomado. As parcelas voltam a sair a partir deste mês, sem cobrar os meses da pausa.'
      : count === 1
        ? 'Fee retomado. 1 parcela já está em A receber; os meses da pausa não foram cobrados.'
        : `Fee retomado. ${count} parcelas já estão em A receber; os meses da pausa não foram cobrados.`,
  validFromBeforeStart: (start: string) =>
    `O reajuste não pode valer antes do primeiro mês do fee (${competenceLabel(start)}). Escolha ${competenceLabel(start)} ou um mês depois.`,
  adjustmentTooHigh: 'O valor reajustado passa do limite de R$ 9.999.999,99. Confira o percentual.',
  adjustmentSameAmount: (cents: number) =>
    `O fee já vale ${formatBrl(cents)} a partir deste mês. Informe outro percentual ou outro valor.`,
  adjustmentKeptPartial: (count: number) =>
    count === 1
      ? '1 parcela já tem recebimento parcial e ficou com o valor antigo. Confira-a em A receber.'
      : `${count} parcelas já têm recebimento parcial e ficaram com o valor antigo. Confira-as em A receber.`,
  lastBeforeStart: (start: string) =>
    `O último mês não pode vir antes do primeiro mês do fee (${competenceLabel(start)}).`,
  lastTooFar: (limit: string) =>
    `Escolha um último mês até ${competenceLabel(limit)}. Para um contrato mais longo, deixe o fee ativo e encerre mais perto do fim.`,
  endDone: (last: string, canceled: number) =>
    canceled === 0
      ? `Fee encerrado. A última parcela é a de ${competenceLabel(last)}.`
      : canceled === 1
        ? `Fee encerrado. A última parcela é a de ${competenceLabel(last)}; 1 parcela em aberto depois dela foi cancelada.`
        : `Fee encerrado. A última parcela é a de ${competenceLabel(last)}; ${canceled} parcelas em aberto depois dela foram canceladas.`,
  endCancelReason: (last: string) => `Fee encerrado em ${competenceLabel(last)}.`,
  endConfirm: (last: string) =>
    `Cancelar também as parcelas em aberto depois de ${competenceLabel(last)}?`,
});

// ---------------------------------------------------------------------------
// Avisos de 30 dias (reajuste e fim): notificação, e-mail e push (H.2.2-B e H.8)

export type RecurrenceAlertKind = 'adjustment' | 'end';

/**
 * Os textos do aviso do fee: o título (assunto do e-mail e do push) e a frase de H.2.2-B, com o
 * nome do cliente e o mês. "Reajuste do fee de Padaria Sol em mar/2027: confira o índice do período
 * e aplique em Financeiro → Fee mensal." / "O fee de Padaria Sol termina em mar/2027 (última
 * parcela). Renove ou encerre."
 */
export function recurrenceAlertTexts(
  kind: RecurrenceAlertKind,
  clientName: string,
  competence: string,
): { title: string; message: string; pushTitle: string } {
  const month = competenceLabel(competence);
  if (kind === 'adjustment') {
    return {
      title: `Reajuste do fee de ${clientName} em ${month}`,
      message: FINANCE_MESSAGES.adjustmentAlert(clientName, month),
      pushTitle: `Reajuste do fee — ${clientName}`,
    };
  }
  return {
    title: `O fee de ${clientName} termina em ${month}`,
    message: FINANCE_MESSAGES.endAlert(clientName, month),
    pushTitle: `Fee no fim — ${clientName}`,
  };
}
