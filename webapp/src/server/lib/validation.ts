import 'server-only';
import type { z } from 'zod';
import { ValidationError } from './errors';

/**
 * Valida a entrada de um caso de uso com zod. Falha vira `ValidationError`
 * com os erros por campo (mensagens do schema, em pt-BR).
 */
export function parseInput<S extends z.ZodType>(
  schema: S,
  input: unknown,
  message?: string,
): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw ValidationError.fromIssues(result.error.issues, message);
  }
  return result.data;
}
