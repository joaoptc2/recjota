/**
 * Fusos horários oferecidos no cadastro do cliente. Código puro (servidor e
 * navegador): o fuso é um identificador IANA (`America/Sao_Paulo`), exibido
 * cru nas listas como no Laravel (TELAS-381).
 */

/** Fusos do Brasil, do mais usado ao menos usado (aparecem primeiro na lista). */
export const BRAZIL_TIMEZONES = Object.freeze([
  'America/Sao_Paulo',
  'America/Bahia',
  'America/Fortaleza',
  'America/Recife',
  'America/Belem',
  'America/Maceio',
  'America/Araguaina',
  'America/Santarem',
  'America/Manaus',
  'America/Cuiaba',
  'America/Campo_Grande',
  'America/Porto_Velho',
  'America/Boa_Vista',
  'America/Rio_Branco',
  'America/Eirunepe',
  'America/Noronha',
] as const);

/** `true` quando o nome é um fuso IANA reconhecido pelo runtime. */
export function isKnownTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 64) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Todos os fusos IANA do runtime, fora os do Brasil (para o segundo grupo da lista). */
export function otherTimeZones(): string[] {
  const brazil = new Set<string>(BRAZIL_TIMEZONES);
  const all =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC'];
  return all.filter((zone) => !brazil.has(zone));
}
