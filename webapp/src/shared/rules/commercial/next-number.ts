import { formatDocumentNumber } from '../document-number';
import { COMMERCIAL_MESSAGES } from './messages';

/**
 * "Próximo número de orçamento em 2026" e "Próximo número de contrato em 2026" (ESPEC-FASES-2-4,
 * G.2.1, item 1; A.8 `setSequenceFloor`): a agência segue a série que já usava (o modelo da marca
 * mostra 112) e o número **só aumenta**. Código puro: o caso de uso lê o maior número já gravado
 * no ano e o contador da sequência e pergunta aqui.
 */

export type NumberedScope = 'quote' | 'contract';

export interface SequenceState {
  /** Maior sequencial já gravado num documento do ano (`quotes`/`contracts`); nulo = nenhum. */
  highestUsed: number | null;
  /** `document_sequences.last_value` do ano; nulo = a linha não existe (nada foi numerado). */
  lastValue: number | null;
}

/** O número que o próximo envio receberia: depois do maior entre o usado e o contador. */
export function nextNumberOf(state: SequenceState): number {
  return Math.max(state.highestUsed ?? 0, state.lastValue ?? 0) + 1;
}

/**
 * Problema do "próximo número" pedido, ou `null` se ele vale. Pedir o mesmo que já seria o
 * próximo não muda nada (vale); pedir menos volta a série e é recusado com o texto da tela:
 * "O próximo número não pode voltar: o orçamento 2026/112 já existe. Use 113 ou mais." Quando o
 * contador já passou do maior documento gravado (a série foi adiantada antes), o texto cita o
 * contador em vez de um documento que não existe.
 */
export function nextNumberProblem(input: {
  scope: NumberedScope;
  year: number;
  requested: number;
  state: SequenceState;
}): string | null {
  const minimum = nextNumberOf(input.state);
  if (input.requested >= minimum) {
    return null;
  }
  const used = input.state.highestUsed;
  if (used !== null && used >= (input.state.lastValue ?? 0)) {
    const existing = formatDocumentNumber(input.scope, input.year, used);
    return input.scope === 'quote'
      ? COMMERCIAL_MESSAGES.settings.numberCannotGoBack(existing, minimum)
      : COMMERCIAL_MESSAGES.settings.contractNumberCannotGoBack(existing, minimum);
  }
  const noun = input.scope === 'quote' ? 'orçamentos' : 'contratos';
  return `O próximo número não pode voltar: a numeração de ${noun} de ${input.year} já está em ${minimum - 1}. Use ${minimum} ou mais.`;
}
