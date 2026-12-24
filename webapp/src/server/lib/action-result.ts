import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { DomainError, type FieldErrors, RateLimitedError, ValidationError } from './errors';
import { logger } from './logger';

/**
 * Resultado das funções prontas para Server Actions (`useActionState`):
 * sucesso com mensagem/redirecionamento, ou falha com erros por campo e uma
 * mensagem geral — sempre em pt-BR, dizendo o que aconteceu e o que fazer.
 * A Server Action da interface só repassa (e chama `redirect(redirectTo)`).
 */

export interface ActionSuccess<T = undefined> {
  ok: true;
  message?: string;
  redirectTo?: string;
  data?: T;
}

export interface ActionFailure {
  ok: false;
  /** Mensagem geral (alerta no topo do formulário). */
  message: string;
  /** Erros por campo (`_form` = geral). */
  errors: FieldErrors;
  /** Valores para reapresentar no formulário (nunca senha). */
  values?: Record<string, string>;
  /** Status HTTP equivalente (403, 404, 422, 429...). */
  status: number;
  /** Segundos de espera, quando bloqueado por excesso de tentativas. */
  retryAfterSeconds?: number;
}

export type ActionResult<T = undefined> = ActionSuccess<T> | ActionFailure;

export const UNEXPECTED_ERROR_MESSAGE =
  'Não foi possível concluir agora por um erro inesperado. Tente de novo em alguns minutos; se continuar, avise a agência.';

/** Converte um erro em `ActionFailure`. Redirecionamentos do Next são relançados. */
export function actionFailure(
  error: unknown,
  options: { values?: Record<string, string> } = {},
): ActionFailure {
  unstable_rethrow(error);
  const values = options.values ? { values: options.values } : {};
  if (error instanceof ValidationError) {
    return {
      ok: false,
      message: error.message,
      errors: error.fieldErrors,
      status: error.status,
      ...values,
    };
  }
  if (error instanceof RateLimitedError) {
    return {
      ok: false,
      message: error.message,
      errors: {},
      status: error.status,
      retryAfterSeconds: error.retryAfterSeconds,
      ...values,
    };
  }
  if (error instanceof DomainError) {
    return { ok: false, message: error.message, errors: {}, status: error.status, ...values };
  }
  logger.error({ err: error }, 'Erro inesperado numa ação de formulário');
  return { ok: false, message: UNEXPECTED_ERROR_MESSAGE, errors: {}, status: 500, ...values };
}

/** Texto de um campo do FormData (arquivos e ausentes viram `undefined`). */
export function formText(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === 'string' ? value : undefined;
}

/** Vários campos de texto de uma vez: `{ email: '...', password: '...' }`. */
export function formFields<const K extends string>(
  formData: FormData,
  names: readonly K[],
): Record<K, string | undefined> {
  const out = {} as Record<K, string | undefined>;
  for (const name of names) {
    out[name] = formText(formData, name);
  }
  return out;
}
