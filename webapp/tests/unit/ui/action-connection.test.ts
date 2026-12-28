import { describe, expect, it } from 'vitest';
import {
  callActionSafely,
  connectionFailureKind,
  connectionLostText,
  connectionOutcome,
  isConnectionFailure,
  withConnectionFallback,
} from '@/components/feedback/action-connection';
import { BAD_RESPONSE_MESSAGE, FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';

/**
 * Sem conexão nos formulários (ARQUITETURA, seções 15 e 21): a falha de
 * comunicação com a Server Action vira o aviso — a rejeição do `fetch`
 * (`TypeError`, sem rede) e o erro **sem `digest`** que o cliente do Next lança
 * quando a resposta não é da Server Action (o 502/503 em HTML do proxy no
 * deploy, B-21). O erro que o servidor lançou chega com `digest` (o defeito,
 * o redirecionamento, o 404/403) e segue para a borda de cima, como antes. O
 * comportamento no navegador (o formulário montado de novo, o texto que fica,
 * o foco no aviso) é conferido nos e2e de `aprovacao.spec.ts`,
 * `clientes.spec.ts`, `planejamento.spec.ts`, `tarefas.spec.ts`,
 * `biblioteca.spec.ts`, `acesso.spec.ts`, `fila-portal.spec.ts` e
 * `avisos.spec.ts`.
 */

const redirect = Object.assign(new Error('NEXT_REDIRECT'), {
  digest: 'NEXT_REDIRECT;replace;/entrar;307;',
});
const notFound = Object.assign(new Error('NEXT_HTTP_ERROR_FALLBACK;404'), {
  digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
});
/** O defeito do servidor, como o cliente o recebe em produção: mensagem genérica e `digest`. */
const serverDefect = Object.assign(
  new Error('An error occurred in the Server Components render.'),
  { digest: '2338453171' },
);
/** O que o cliente do Next lança com o 502 em HTML (server-action-reducer, Next 16). */
const unexpectedResponse = new Error('An unexpected response was received from the server.');

describe('connectionFailureKind / isConnectionFailure', () => {
  it('a rejeição do fetch (TypeError) é "sem conexão"', () => {
    expect(connectionFailureKind(new TypeError('Failed to fetch'))).toBe('offline');
    expect(isConnectionFailure(new TypeError('Failed to fetch'))).toBe(true);
  });

  it('a resposta inesperada do servidor (Error sem digest: 502 em HTML, text/plain, ação desconhecida) é "resposta inesperada" (B-21)', () => {
    expect(connectionFailureKind(unexpectedResponse)).toBe('bad-response');
    expect(isConnectionFailure(unexpectedResponse)).toBe(true);
    // Com text/plain e status >= 400, o Next usa o corpo como mensagem.
    expect(connectionFailureKind(new Error('Bad Gateway'))).toBe('bad-response');
    // A ação que o servidor atualizado não conhece mais (depois de um deploy).
    class UnrecognizedActionError extends Error {}
    expect(
      connectionFailureKind(new UnrecognizedActionError('Server Action "x" was not found')),
    ).toBe('bad-response');
  });

  it('o erro com digest (defeito, redirecionamento, 404) não é falha de comunicação', () => {
    expect(connectionFailureKind(redirect)).toBeNull();
    expect(connectionFailureKind(notFound)).toBeNull();
    expect(connectionFailureKind(serverDefect)).toBeNull();
    // Até um TypeError do servidor (com digest) segue para cima.
    expect(
      connectionFailureKind(Object.assign(new TypeError('x is undefined'), { digest: '1' })),
    ).toBeNull();
    expect(isConnectionFailure(redirect)).toBe(false);
  });

  it('o que não é Error não é falha de comunicação', () => {
    expect(connectionFailureKind(null)).toBeNull();
    expect(connectionFailureKind('Failed to fetch')).toBeNull();
    expect(connectionFailureKind({ message: 'x' })).toBeNull();
  });
});

describe('connectionLostText', () => {
  it('escolhe o texto pelo tipo; um texto só vale para "sem conexão" e a resposta inesperada usa o padrão', () => {
    expect(connectionLostText('offline', FORM_CONNECTION_MESSAGES)).toBe(
      FORM_CONNECTION_MESSAGES.offline,
    );
    expect(connectionLostText('bad-response', FORM_CONNECTION_MESSAGES)).toBe(
      FORM_CONNECTION_MESSAGES.badResponse,
    );
    expect(connectionLostText('offline', 'Sem conexão: x.')).toBe('Sem conexão: x.');
    expect(connectionLostText('bad-response', 'Sem conexão: x.')).toBe(BAD_RESPONSE_MESSAGE);
  });

  it('a resposta inesperada diz que o servidor não respondeu direito e pede para aguardar, sem afirmar que nada mudou', () => {
    for (const text of [BAD_RESPONSE_MESSAGE, FORM_CONNECTION_MESSAGES.badResponse]) {
      expect(text).toContain('O servidor não respondeu direito');
      expect(text).toMatch(/[Aa]guarde alguns instantes/);
      expect(text).toContain('não deu para confirmar');
      expect(text).not.toMatch(/nada (mudou|foi|aconteceu)/);
    }
  });
});

describe('connectionOutcome', () => {
  it('só vira aviso depois de um envio do formulário, com o rascunho e o tipo', () => {
    const draft = { body: 'texto digitado' };
    expect(connectionOutcome(new TypeError('Failed to fetch'), { draft })).toEqual({
      lost: true,
      draft,
      kind: 'offline',
    });
    expect(connectionOutcome(unexpectedResponse, { draft })).toEqual({
      lost: true,
      draft,
      kind: 'bad-response',
    });
  });

  it('sem envio em andamento (defeito na montagem), ou o erro do servidor, segue para cima', () => {
    expect(connectionOutcome(new TypeError('x is undefined'), null)).toEqual({ lost: false });
    expect(connectionOutcome(unexpectedResponse, null)).toEqual({ lost: false });
    expect(connectionOutcome(redirect, { draft: { body: '' } })).toEqual({ lost: false });
    expect(connectionOutcome(serverDefect, { draft: { body: '' } })).toEqual({ lost: false });
  });
});

describe('callActionSafely', () => {
  const message = 'Sem conexão com o servidor: não deu para confirmar.';

  it('sem conexão ou com a resposta inesperada, devolve a recusa (status 0) com o texto do tipo', async () => {
    await expect(
      callActionSafely(async () => {
        throw new TypeError('Failed to fetch');
      }, message),
    ).resolves.toEqual({ ok: false, message, errors: {}, status: 0 });
    await expect(
      callActionSafely(async () => {
        throw unexpectedResponse;
      }, message),
    ).resolves.toEqual({ ok: false, message: BAD_RESPONSE_MESSAGE, errors: {}, status: 0 });
  });

  it('o retorno da ação passa direto; o erro do servidor continua lançando', async () => {
    const ok = { ok: true as const, message: 'Pasta criada.' };
    await expect(callActionSafely(async () => ok, message)).resolves.toBe(ok);
    await expect(
      callActionSafely(async () => {
        throw redirect;
      }, message),
    ).rejects.toBe(redirect);
    await expect(
      callActionSafely(async () => {
        throw serverDefect;
      }, message),
    ).rejects.toBe(serverDefect);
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

  it('com a resposta inesperada do servidor (502), a recusa diz que o servidor não respondeu direito', async () => {
    const action = withConnectionFallback(async (_state: null, _data: string) => {
      throw unexpectedResponse;
    }, message);
    await expect(action(null, 'dados')).resolves.toEqual({
      ok: false,
      message: BAD_RESPONSE_MESSAGE,
      errors: {},
      status: 0,
    });
  });

  it('o retorno do servidor passa direto; o redirecionamento e o defeito continuam lançando', async () => {
    type State = { ok: true; message: string } | null;
    const ok: State = { ok: true, message: 'Salvo.' };
    const passes = withConnectionFallback<State, string>(async () => ok, message);
    await expect(passes(null, 'x')).resolves.toBe(ok);
    const redirects = withConnectionFallback<State, string>(async () => {
      throw redirect;
    }, message);
    await expect(redirects(null, 'x')).rejects.toBe(redirect);
    const breaks = withConnectionFallback<State, string>(async () => {
      throw serverDefect;
    }, message);
    await expect(breaks(null, 'x')).rejects.toBe(serverDefect);
  });
});
