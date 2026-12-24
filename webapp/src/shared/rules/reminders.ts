import { addCalendarDays, localDateIn, startOfLocalDay } from './agency-time';

/**
 * Lembretes com prazo (ESPEC-FASES-2-4, A.11): qual estágio de lembrete é devido agora. Código
 * puro; a rotina (no worker) reivindica o estágio no banco e manda o e-mail.
 *
 * Cada estágio conta em **dias de calendário** no fuso informado a partir da data local do prazo
 * (`offsetDays`: −3 = três dias antes, 0 = no dia, 2 = dois dias depois) e começa à hora local
 * `notBeforeLocal` desse dia (padrão 00:00). Estágio 1 é o primeiro da lista; `currentStage` é o
 * último já enviado (0 = nenhum).
 *
 * Regras:
 * - devolve o estágio **mais adiantado** já começado e ainda não enviado; os anteriores ficam para
 *   trás (com "Hoje é o último dia" devido, "Faltam 3 dias" não sai mais);
 * - estágio de antes do prazo (`offsetDays <= 0`) não sai depois do prazo;
 * - `catchUpDays` limita o atraso aceito: um estágio que começou há mais tempo que isso não sai
 *   (uma fila parada não manda lembrete velho, nem três de uma vez).
 */

export interface ReminderStage {
  /** Dias de calendário em relação à data local do prazo (negativo = antes). */
  offsetDays: number;
  /** Hora local a partir da qual o estágio vale ("HH:mm"); padrão "00:00". */
  notBeforeLocal?: string;
}

export interface DueReminderInput {
  now: Date;
  dueAt: Date;
  stages: readonly ReminderStage[];
  /** Último estágio já enviado (0 = nenhum). */
  currentStage: number;
  timeZone: string;
  /** Atraso máximo aceito, em dias (pode ser fracionário). */
  catchUpDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

function startOfStage(dueAt: Date, stage: ReminderStage, timeZone: string): Date {
  const date = addCalendarDays(localDateIn(dueAt, timeZone), stage.offsetDays);
  const base = startOfLocalDay(date, timeZone);
  const time = stage.notBeforeLocal ?? '00:00';
  const match = TIME.exec(time);
  if (match === null) {
    throw new RangeError(`Hora "${time}" fora do formato HH:mm.`);
  }
  // A hora local do dia: soma ao início do dia local. Nos fusos do Brasil (sem horário de verão
  // desde 2019) a soma é exata; num fuso com salto naquele dia, o estágio anda junto.
  return new Date(base.getTime() + (Number(match[1]) * 60 + Number(match[2])) * 60_000);
}

/** O estágio devido agora (1, 2, …) ou `null`. Lança `RangeError` com estágios fora de ordem. */
export function dueReminderStage(input: DueReminderInput): number | null {
  const { now, dueAt, stages, currentStage, timeZone, catchUpDays } = input;
  for (let index = 1; index < stages.length; index++) {
    if ((stages[index]?.offsetDays ?? 0) < (stages[index - 1]?.offsetDays ?? 0)) {
      throw new RangeError('Os estágios de lembrete precisam estar em ordem de offsetDays.');
    }
  }
  for (let number = stages.length; number > currentStage; number--) {
    const stage = stages[number - 1];
    if (stage === undefined) {
      continue;
    }
    const start = startOfStage(dueAt, stage, timeZone);
    if (now.getTime() < start.getTime()) {
      continue;
    }
    // O mais adiantado já começado: ou é ele, ou nenhum.
    if (stage.offsetDays <= 0 && now.getTime() >= dueAt.getTime()) {
      return null;
    }
    if (now.getTime() - start.getTime() > catchUpDays * DAY_MS) {
      return null;
    }
    return number;
  }
  return null;
}

/** Quando começa cada estágio (para telas e testes). */
export function reminderStageStarts(
  dueAt: Date,
  stages: readonly ReminderStage[],
  timeZone: string,
): Date[] {
  return stages.map((stage) => startOfStage(dueAt, stage, timeZone));
}
