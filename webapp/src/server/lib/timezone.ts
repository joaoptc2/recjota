import 'server-only';

/** Fuso padrão do Brasil; rótulo amigável "horário de Brasília". */
export const BRASILIA_TIMEZONE = 'America/Sao_Paulo';

/** `true` quando o nome é um fuso IANA reconhecido pelo runtime (ex.: 'America/Sao_Paulo'). */
export function isValidTimeZone(timeZone: string): boolean {
  if (timeZone.trim() === '') {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}
