import 'server-only';
import { decodeTime, isValid, monotonicFactory } from 'ulid';

/**
 * ULID é a chave pública de toda entidade exposta em URL. O id inteiro nunca
 * sai do servidor. Gerador monotônico: ULIDs do mesmo milissegundo continuam
 * em ordem crescente.
 */
const factory = monotonicFactory();

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Novo ULID (26 caracteres, Crockford base32, maiúsculo). */
export function newUlid(seedTime?: number): string {
  return factory(seedTime);
}

/** `true` se `value` é um ULID canônico (útil para validar parâmetros de rota). */
export function isUlid(value: unknown): value is string {
  return typeof value === 'string' && ULID_PATTERN.test(value) && isValid(value);
}

/** Momento de criação codificado no ULID. */
export function ulidDate(value: string): Date {
  return new Date(decodeTime(value));
}
