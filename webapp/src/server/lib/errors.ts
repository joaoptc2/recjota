import 'server-only';

/**
 * Erros de domínio. A mensagem é sempre em pt-BR e diz o que aconteceu e o
 * que fazer: ela pode ser mostrada ao usuário sem tradução. Detalhes técnicos
 * vão em `details` (para log), nunca na mensagem.
 */

export interface DomainErrorOptions {
  /** Código estável para tratamento programático (ex.: 'forbidden'). */
  code?: string;
  /** Status HTTP sugerido para route handlers e páginas de erro. */
  status?: number;
  /** Contexto técnico para log. Nunca coloque segredos aqui. */
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class DomainError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(message: string, options: DomainErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.code = options.code ?? 'domain_error';
    this.status = options.status ?? 400;
    this.details = options.details;
  }
}

export class ForbiddenError extends DomainError {
  constructor(
    message = 'Você não tem permissão para acessar este conteúdo. Se precisar de acesso, peça ao administrador da agência.',
    options: Omit<DomainErrorOptions, 'status'> = {},
  ) {
    super(message, { code: 'forbidden', ...options, status: 403 });
  }
}

export class NotFoundError extends DomainError {
  constructor(
    message = 'Não encontramos o que você procurou. Confira o endereço ou volte para a lista e tente de novo.',
    options: Omit<DomainErrorOptions, 'status'> = {},
  ) {
    super(message, { code: 'not_found', ...options, status: 404 });
  }
}

/** Erros por campo: `{ campo: ['mensagem', ...] }`. Erros gerais ficam em `_form`. */
export type FieldErrors = Record<string, string[]>;

export const FORM_ERROR_KEY = '_form';

/** Issue mínima compatível com as issues do Zod (path + message). */
export interface IssueLike {
  path: ReadonlyArray<PropertyKey>;
  message: string;
}

export class ValidationError extends DomainError {
  readonly fieldErrors: FieldErrors;

  constructor(
    fieldErrors: FieldErrors,
    message = 'Alguns campos precisam de correção. Revise os campos destacados e tente de novo.',
    options: Omit<DomainErrorOptions, 'status'> = {},
  ) {
    super(message, { code: 'validation_failed', ...options, status: 422 });
    this.fieldErrors = fieldErrors;
  }

  /** Converte as issues de um ZodError (ou equivalente) em erros por campo. */
  static fromIssues(issues: ReadonlyArray<IssueLike>, message?: string): ValidationError {
    const fieldErrors: FieldErrors = {};
    for (const issue of issues) {
      const key = issue.path.length === 0 ? FORM_ERROR_KEY : issue.path.map(String).join('.');
      fieldErrors[key] ??= [];
      fieldErrors[key].push(issue.message);
    }
    return new ValidationError(fieldErrors, message);
  }

  /** Atalho para um único campo. */
  static field(field: string, message: string): ValidationError {
    return new ValidationError({ [field]: [message] });
  }
}

export class InvalidStateTransition extends DomainError {
  readonly from: string;
  readonly to: string;

  constructor(from: string, to: string, message?: string) {
    super(
      message ??
        `Não é possível mudar o status de "${from}" para "${to}". Atualize a página para ver o status atual e tente de novo.`,
      { code: 'invalid_state_transition', status: 409, details: { from, to } },
    );
    this.from = from;
    this.to = to;
  }
}

export class RateLimitedError extends DomainError {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number, message?: string) {
    const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
    super(
      message ??
        `Muitas tentativas em pouco tempo. Aguarde ${describeWait(seconds)} e tente de novo.`,
      {
        code: 'rate_limited',
        status: 429,
        details: { retryAfterSeconds: seconds },
      },
    );
    this.retryAfterSeconds = seconds;
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}

function describeWait(seconds: number): string {
  if (seconds < 60) {
    return seconds === 1 ? '1 segundo' : `${seconds} segundos`;
  }
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? '1 minuto' : `${minutes} minutos`;
}
