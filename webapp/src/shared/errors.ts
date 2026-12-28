/**
 * Erros de domínio compartilhados entre servidor e cliente (código puro, sem
 * 'server-only'). Ficam aqui os que a lógica de `src/shared` precisa lançar —
 * a máquina de estados do post lança `InvalidStateTransition`. O resto da
 * família (ForbiddenError, ValidationError...) vive em
 * `src/server/lib/errors.ts`, que re-exporta estes: `instanceof` funciona
 * igual dos dois lados.
 *
 * A mensagem é sempre em pt-BR e diz o que aconteceu e o que fazer: pode ser
 * mostrada ao usuário sem tradução. Detalhes técnicos vão em `details` (para
 * log), nunca na mensagem.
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

/** Mudança de status proibida pela máquina de estados (409). */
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
