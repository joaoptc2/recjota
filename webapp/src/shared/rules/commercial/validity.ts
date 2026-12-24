import { addCalendarDays, agencyToday, endOfAgencyDay } from '../agency-time';

/**
 * Validade do orçamento e prazos do comercial no calendário da agência (ESPEC-FASES-2-4, A.8 e
 * C-D3): 15 dias corridos a partir do envio, até 23:59:59 em Recife (`AGENCY_TIMEZONE`), imune ao
 * horário de verão de São Paulo. O "agora" vem do relógio do banco (`dbClock`) no caso de uso.
 * Código puro.
 */

export const QUOTE_VALIDITY = Object.freeze({
  defaultDays: 15,
  minDays: 1,
  maxDays: 90,
  /** O link continua abrindo (só para ler o estado e baixar o comprovante) 30 dias depois. */
  linkGraceDays: 30,
  /** "Vencem em 3 dias" no hub e no painel inicial. */
  expiringSoonDays: 3,
});

export interface QuoteValidity {
  /** Data do envio (`AAAA-MM-DD`, Recife): a data do cabeçalho do documento. */
  issuedOn: string;
  /** Último dia em que o preço vale (`AAAA-MM-DD`, Recife). */
  validUntil: string;
  /** Fim do último dia (23:59:59.999 em Recife), em UTC: `expires_at`. */
  expiresAt: Date;
}

/**
 * Validade de um envio feito em `now`: emitido hoje em Recife, vale até hoje + `validDays` dias
 * corridos, até o fim do dia. Enviado em 24/12/2026 com 15 dias → vale até 08/01/2027 23:59:59.
 */
export function quoteValidity(now: Date, validDays: number): QuoteValidity {
  if (
    !Number.isInteger(validDays) ||
    validDays < QUOTE_VALIDITY.minDays ||
    validDays > QUOTE_VALIDITY.maxDays
  ) {
    throw new RangeError(`Validade de ${validDays} dias fora de 1 a 90.`);
  }
  const issuedOn = agencyToday(now);
  const validUntil = addCalendarDays(issuedOn, validDays);
  return { issuedOn, validUntil, expiresAt: endOfAgencyDay(validUntil) };
}

/** Venceu? (Depois do último instante do último dia.) */
export function isQuoteExpired(expiresAt: Date, now: Date): boolean {
  return now.getTime() > expiresAt.getTime();
}

/** Até quando o link de aceite abre: o fim da validade + 30 dias (só leitura depois de vencer). */
export function quoteLinkExpiresAt(versionExpiresAt: Date): Date {
  return new Date(versionExpiresAt.getTime() + QUOTE_VALIDITY.linkGraceDays * 86_400_000);
}

/**
 * Dias de calendário de hoje (Recife) até `date` (`AAAA-MM-DD`): 0 = vence hoje, negativo = já
 * passou.
 */
export function calendarDaysUntil(date: string, now: Date): number {
  const today = agencyToday(now);
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  const [dy, dm, dd] = date.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / 86_400_000);
}

/** "Vence em até N dias" (inclui hoje) e ainda não venceu. */
export function expiresWithinDays(
  validUntil: string,
  expiresAt: Date,
  now: Date,
  days: number = QUOTE_VALIDITY.expiringSoonDays,
): boolean {
  if (isQuoteExpired(expiresAt, now)) {
    return false;
  }
  return calendarDaysUntil(validUntil, now) <= days;
}

/** Prazo para assinar o contrato: fim do dia (Recife) de hoje + `days`. */
export function signingDeadlineAt(now: Date, days: number): Date {
  if (!Number.isInteger(days) || days < 1) {
    throw new RangeError(`Prazo de assinatura de ${days} dias inválido.`);
  }
  return endOfAgencyDay(addCalendarDays(agencyToday(now), days));
}
