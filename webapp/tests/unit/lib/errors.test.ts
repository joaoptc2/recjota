import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ConflictError,
  DomainError,
  FORM_ERROR_KEY,
  ForbiddenError,
  GoneError,
  InvalidStateTransition,
  isDomainError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';

describe('erros de domínio', () => {
  it('têm status e código estáveis e mensagem em pt-BR', () => {
    const forbidden = new ForbiddenError();
    expect(forbidden.status).toBe(403);
    expect(forbidden.code).toBe('forbidden');
    expect(forbidden.message).toMatch(/peça ao administrador/);
    expect(new NotFoundError().status).toBe(404);
    expect(isDomainError(forbidden)).toBe(true);
    expect(isDomainError(new Error('x'))).toBe(false);
    expect(forbidden).toBeInstanceOf(DomainError);
    expect(forbidden.name).toBe('ForbiddenError');
  });

  it('ValidationError agrupa as issues do zod por campo', () => {
    const schema = z.object({ caption: z.string().min(1, 'Escreva a legenda.'), when: z.string() });
    const result = schema.safeParse({ caption: '' });
    expect(result.success).toBe(false);
    const error = ValidationError.fromIssues(result.error?.issues ?? []);
    expect(error.status).toBe(422);
    expect(error.fieldErrors.caption).toEqual(['Escreva a legenda.']);
    expect(error.fieldErrors.when).toHaveLength(1);
    expect(ValidationError.fromIssues([{ path: [], message: 'Geral' }]).fieldErrors).toEqual({
      [FORM_ERROR_KEY]: ['Geral'],
    });
    expect(ValidationError.field('email', 'E-mail inválido.').fieldErrors).toEqual({
      email: ['E-mail inválido.'],
    });
  });

  it('InvalidStateTransition guarda origem e destino', () => {
    const error = new InvalidStateTransition('published', 'draft');
    expect(error.status).toBe(409);
    expect(error.from).toBe('published');
    expect(error.to).toBe('draft');
    expect(error.message).toMatch(/Atualize a página/);
  });

  it('ConflictError (409) e GoneError (410) seguem o padrão das classes por status (ESPEC-FASES-2-4, B5)', () => {
    const conflict = new ConflictError();
    expect(conflict.status).toBe(409);
    expect(conflict.code).toBe('conflict');
    expect(conflict.name).toBe('ConflictError');
    expect(conflict).toBeInstanceOf(DomainError);
    expect(conflict.message).toMatch(/Recarregue a página e tente de novo/);
    const gone = new GoneError();
    expect(gone.status).toBe(410);
    expect(gone.code).toBe('gone');
    expect(gone.name).toBe('GoneError');
    expect(gone.message).toMatch(/não está mais disponível/);
    // Mensagem própria e detalhes técnicos só em `details`; o status não se troca por opção.
    const custom = new ConflictError('A escolha já foi enviada.', {
      code: 'gallery_submitted',
      details: { galleryId: 7 },
    });
    expect(custom.message).toBe('A escolha já foi enviada.');
    expect(custom.code).toBe('gallery_submitted');
    expect(custom.details).toEqual({ galleryId: 7 });
    expect(custom.status).toBe(409);
  });

  it('RateLimitedError diz quanto esperar', () => {
    expect(new RateLimitedError(1).message).toMatch(/Aguarde 1 segundo e tente de novo/);
    expect(new RateLimitedError(42.2).retryAfterSeconds).toBe(43);
    expect(new RateLimitedError(90).message).toMatch(/Aguarde 2 minutos/);
    expect(new RateLimitedError(30).status).toBe(429);
  });
});
