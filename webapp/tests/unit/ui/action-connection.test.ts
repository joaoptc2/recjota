import { describe, expect, it } from 'vitest';
import {
  connectionOutcome,
  isConnectionFailure,
  withConnectionFallback,
} from '@/components/feedback/action-connection';

/**
 * Sem conexão nos formulários (ARQUITETURA, seções 15 e 21): a rejeição do
 * `fetch` da Server Action (`TypeError`) vira o aviso de conexão; qualquer
 * outro erro (o redirecionamento do Next, um defeito) segue para a borda de
 * cima, como antes. O comportamento no navegador (o formulário montado de
 * novo, o texto que fica, o foco no aviso) é conferido nos e2e de
 * `aprovacao.spec.ts`, `fila-portal.spec.ts` e `avisos.spec.ts`.
 */

const redirect = Object.assign(new Error('NEXT_REDIRECT'), {
  digest: 'NEXT_REDIRECT;replace;/entrar;307;',
});

describe('isConnectionFailure', () => {
  it('a rejeição do fetch (TypeError) é falha de conexão; o redirecionamento e outros erros, não', () => {
    expect(isConnectionFailure(new TypeError('Failed to fetch'))).toBe(true);
    expect(isConnectionFailure(redirect)).toBe(false);
    expect(
      isConnectionFailure(new Error('An unexpected response was received from the server.')),
    ).toBe(false);
    expect(isConnectionFailure(null)).toBe(false);
  });
});

describe('connectionOutcome', () => {
  it('só vira aviso de conexão depois de um envio do formulário, com o rascunho dele', () => {
    const draft = { body: 'texto digitado' };
    expect(connectionOutcome(new TypeError('Failed to fetch'), { draft })).toEqual({
      lost: true,
      draft,
    });
  });

  it('sem envio em andamento (defeito na montagem), ou outro erro, segue para cima', () => {
    expect(connectionOutcome(new TypeError('x is undefined'), null)).toEqual({ lost: false });
    expect(connectionOutcome(redirect, { draft: { body: '' } })).toEqual({ lost: false });
  });
});

describe('withConnectionFallback', () => {
  const message = 'Sem conexão com o servidor: não deu para confirmar.';

  it('sem conexão, devolve a recusa com o aviso (status 0) em vez de lançar', async () => {
    const action = withConnectionFallback(async (_state: null, _data: string) => {
      throw new TypeError('Failed to fetch');
    }, message);
    await expect(action(null, 'dados')).resolves.toEqual({
      ok: false,
      message,
      errors: {},
      status: 0,
    });
  });

  it('o retorno do servidor passa direto; o redirecionamento e outros erros continuam lançando', async () => {
    type State = { ok: true; message: string } | null;
    const ok: State = { ok: true, message: 'Salvo.' };
    const passes = withConnectionFallback<State, string>(async () => ok, message);
    await expect(passes(null, 'x')).resolves.toBe(ok);
    const redirects = withConnectionFallback<State, string>(async () => {
      throw redirect;
    }, message);
    await expect(redirects(null, 'x')).rejects.toBe(redirect);
  });
});
