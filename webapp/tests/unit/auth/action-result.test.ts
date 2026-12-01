import { redirect } from 'next/navigation';
import { describe, expect, it } from 'vitest';
import { actionFailure, formFields, UNEXPECTED_ERROR_MESSAGE } from '@/server/lib/action-result';
import { ForbiddenError, RateLimitedError, ValidationError } from '@/server/lib/errors';

describe('resultado das ações de formulário', () => {
  it('converte erros de domínio e esconde erro inesperado', () => {
    expect(actionFailure(ValidationError.field('email', 'Informe seu e-mail.'))).toMatchObject({
      ok: false,
      status: 422,
      errors: { email: ['Informe seu e-mail.'] },
    });
    expect(actionFailure(new RateLimitedError(30))).toMatchObject({
      ok: false,
      status: 429,
      retryAfterSeconds: 30,
    });
    expect(actionFailure(new ForbiddenError())).toMatchObject({
      ok: false,
      status: 403,
      errors: {},
    });
    const unexpected = actionFailure(new Error('detalhe interno com segredo'), {
      values: { email: 'a@b.test' },
    });
    expect(unexpected).toEqual({
      ok: false,
      status: 500,
      message: UNEXPECTED_ERROR_MESSAGE,
      errors: {},
      values: { email: 'a@b.test' },
    });
  });

  it('relança o redirect do Next', () => {
    let error: unknown;
    try {
      redirect('/entrar');
    } catch (e) {
      error = e;
    }
    expect(() => actionFailure(error)).toThrow('NEXT_REDIRECT');
  });

  it('lê só campos de texto do FormData', () => {
    const data = new FormData();
    data.set('email', 'a@b.test');
    data.set('arquivo', new Blob(['x']), 'x.txt');
    expect(formFields(data, ['email', 'arquivo', 'ausente'])).toEqual({
      email: 'a@b.test',
      arquivo: undefined,
      ausente: undefined,
    });
  });
});
