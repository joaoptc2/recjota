import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { galleryPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { FORM_ERROR_KEY, ValidationError } from '@/server/lib/errors';
import { displayTimezone } from '@/server/modules/clients/queries';
import { localInputToUtc } from '@/shared/rules/datetime';
import { expiresAtFromDate, GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { assertClientActive, findGalleryByUlid, type GalleryRow } from '../records';

/**
 * Peças comuns dos casos de uso da agência (ESPEC-FASES-2-4, F.5): o padrão "carregar por ULID
 * sem escopo (inexistente 404; cliente arquivado 404, antes da policy, como `resolveMediaFile`)
 * → policy (403)" e as conversões de data no fuso do cliente.
 */

export type GalleryAction =
  | 'update'
  | 'share'
  | 'deliver'
  | 'delete'
  | 'viewActivity'
  | 'extendDeadline';

/** Galeria por ULID para um caso de uso da agência: 404, cliente arquivado 404, depois a policy. */
export async function galleryForAction(
  ctx: RequestContext,
  galleryUlid: string,
  action: GalleryAction,
  db: DbOrTx = getDb(),
): Promise<GalleryRow> {
  const gallery = await findGalleryByUlid(galleryUlid, db);
  await assertClientActive(db, gallery.clientId);
  assertCan(ctx, galleryPolicy, action, gallery);
  return gallery;
}

/** Erro geral (sem campo) com a própria mensagem no topo: pré-condições, confirmações. */
export function formError(message: string): ValidationError {
  return new ValidationError({ [FORM_ERROR_KEY]: [message] }, message);
}

/** Erros de vários campos com a primeira mensagem como resumo. */
export function fieldsError(problems: Record<string, string>): ValidationError {
  const fieldErrors: Record<string, string[]> = {};
  for (const [field, message] of Object.entries(problems)) {
    fieldErrors[field] = [message];
  }
  return new ValidationError(fieldErrors, Object.values(problems)[0]);
}

/** Fuso do cliente (o do cadastro, ou o padrão da agência). */
export function clientTimeZone(client: { timezone: string | null }): string {
  return displayTimezone(client.timezone);
}

/** "Prazo para escolher" (`datetime-local`) → UTC no fuso do cliente; inválido (DST) → 422. */
export function dueAtFromLocal(value: string | null, timeZone: string, field = 'dueLocal') {
  if (value === null) {
    return null;
  }
  const utc = localInputToUtc(value, timeZone);
  if (utc === null) {
    throw ValidationError.field(field, GALLERY_MESSAGES.invalidDate);
  }
  return utc;
}

/** "Disponível até" (dia) → o último instante do dia no fuso do cliente. */
export function expiresAtFromDay(value: string | null, timeZone: string): Date | null {
  return value === null ? null : expiresAtFromDate(value, timeZone);
}

/** Os nomes dos campos do formulário para os problemas de `galleryDatesProblems`. */
export function datesProblemsToFields(problems: Record<string, string>): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, message] of Object.entries(problems)) {
    fields[key === 'selectionDue' ? 'dueLocal' : key] = message;
  }
  return fields;
}

/** Mesmo instante (ou os dois nulos)? */
export function sameInstant(a: Date | null, b: Date | null): boolean {
  return a === null || b === null ? a === b : a.getTime() === b.getTime();
}

/** Violação de índice único (23505) do Postgres, mesmo embrulhada pelo drizzle. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if ((current as { code?: unknown }).code === '23505') {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
