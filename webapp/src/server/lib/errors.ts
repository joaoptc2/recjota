import 'server-only';

/**
 * Erros de domínio. A mensagem é sempre em pt-BR e diz o que aconteceu e o
 * que fazer: ela pode ser mostrada ao usuário sem tradução. Detalhes técnicos
 * vão em `details` (para log), nunca na mensagem.
 */

import { DomainError, type DomainErrorOptions } from '../../shared/errors';

// DomainError e InvalidStateTransition moram em src/shared/errors.ts (a
// máquina de estados do post, em src/shared/enums, também os lança).
export { DomainError, type DomainErrorOptions, InvalidStateTransition } from '../../shared/errors';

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

/**
 * O pedido esbarrou no estado atual do registro (409): outra pessoa salvou antes
 * (`lock_version`), a escolha já foi enviada, o preço mudou durante a revisão. A mensagem diz o
 * que mudou e o que fazer (recarregar, conferir, reabrir). Criado nas Fases 2 a 4
 * (ESPEC-FASES-2-4, B5); a mudança de status ilegal continua com `InvalidStateTransition`.
 */
export class ConflictError extends DomainError {
  constructor(
    message = 'Esta página ficou desatualizada: outra pessoa mudou este registro enquanto você trabalhava. Recarregue a página e tente de novo.',
    options: Omit<DomainErrorOptions, 'status'> = {},
  ) {
    super(message, { code: 'conflict', ...options, status: 409 });
  }
}

/**
 * O que foi pedido existiu, mas não vale mais (410): link substituído, arquivo .zip vencido,
 * galeria encerrada numa ação ou arquivo. A página pública responde 200 com o estado na tela;
 * o 410 é das Server Actions e dos route handlers (ESPEC-FASES-2-4, A.4).
 */
export class GoneError extends DomainError {
  constructor(
    message = 'Isto não está mais disponível. Peça um link novo a quem enviou ou volte para a página inicial.',
    options: Omit<DomainErrorOptions, 'status'> = {},
  ) {
    super(message, { code: 'gone', ...options, status: 410 });
  }
}

/**
 * Serviço interno (Redis, fila) fora do ar ou sem responder a tempo (503).
 * A falha é fechada: sem o Redis não há limite de tentativas, então o login
 * e as demais telas que dependem dele recusam em vez de seguir sem proteção.
 */
export class ServiceUnavailableError extends DomainError {
  constructor(
    message = 'Não foi possível concluir agora porque um serviço interno está fora do ar. Tente de novo em instantes.',
    options: Omit<DomainErrorOptions, 'status'> = {},
  ) {
    super(message, { code: 'service_unavailable', ...options, status: 503 });
  }
}

/**
 * Corpo da requisição acima do teto (413). Quem lê o corpo para de ler ao
 * passar do teto (`readBodyWithLimit`), sem guardar o resto na memória.
 */
export class PayloadTooLargeError extends DomainError {
  readonly maxBytes: number;

  constructor(
    maxBytes: number,
    message = 'O envio passou do tamanho máximo aceito. Reduza o arquivo e tente de novo.',
  ) {
    super(message, { code: 'payload_too_large', status: 413, details: { maxBytes } });
    this.maxBytes = maxBytes;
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

export function describeWait(seconds: number): string {
  if (seconds < 60) {
    return seconds === 1 ? '1 segundo' : `${seconds} segundos`;
  }
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? '1 minuto' : `${minutes} minutos`;
}
