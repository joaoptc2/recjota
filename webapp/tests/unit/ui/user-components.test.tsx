import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InviteForm } from '@/components/users/invite-form';

/**
 * Formulários com `useActionState` renderizados com um resultado de erro já
 * recebido do servidor (o estado que a Server Action devolveu): o que a
 * pessoa vê depois de enviar.
 */
const actionState = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useActionState: (_action: unknown, initial: unknown) => [
      actionState.current ?? initial,
      () => undefined,
      false,
    ],
  };
});

afterEach(() => {
  actionState.current = null;
});

const ROLES = [
  { value: 'gestor', label: 'Gestor de contas' },
  { value: 'criador', label: 'Criador de conteúdo' },
];

describe('formulário de convite com o erro do servidor', () => {
  it('nome com mais de 255 caracteres: o erro aparece no campo do nome, em pt-BR, ligado por aria (AUTH-327)', () => {
    const message = 'O nome pode ter no máximo 255 caracteres. Abrevie e tente de novo.';
    actionState.current = {
      ok: false,
      message: 'Alguns campos precisam de correção. Revise os campos destacados e tente de novo.',
      errors: { name: [message] },
      values: { name: 'x'.repeat(256), email: 'nova@agencia.test', role: 'criador' },
      status: 422,
    };
    const html = renderToStaticMarkup(
      <InviteForm action={async () => null} roles={ROLES} defaultRole="gestor" />,
    );
    // O erro vem logo abaixo do campo do nome, e o campo aponta para ele.
    expect(html).toMatch(
      new RegExp(
        `<input class="input" id="invite-name" aria-invalid="true" aria-describedby="invite-name-erro"[^>]*>(?:(?!<input).)*<p id="invite-name-erro"[^>]*>${message}</p>`,
      ),
    );
    // Os valores digitados voltam (o papel escolhido continua).
    expect(html).toContain('value="nova@agencia.test"');
    expect(html).toMatch(/<option value="criador" selected="">/);
    // Explicado pelo campo: sem alerta geral repetindo a mensagem.
    expect(html).not.toContain('data-testid="form-error"');
  });

  it('cliente do campo oculto não encontrado: a mensagem aparece no alerta do topo, não some', () => {
    const message = 'Não encontramos este cliente. Atualize a página e escolha o cliente de novo.';
    actionState.current = {
      ok: false,
      message: 'Alguns campos precisam de correção. Revise os campos destacados e tente de novo.',
      errors: { clientUlid: [message] },
      values: { email: 'nova@cliente.test', role: 'client_admin' },
      status: 422,
    };
    const html = renderToStaticMarkup(
      <InviteForm
        action={async () => null}
        roles={ROLES}
        defaultRole="gestor"
        clientUlid="01JCLIENTEULIDQUALQUER0000"
      />,
    );
    expect(html).toContain('data-testid="form-error"');
    expect(html).toContain(message);
  });

  it('sem erro, nenhum campo marcado como inválido', () => {
    const html = renderToStaticMarkup(
      <InviteForm action={async () => null} roles={ROLES} defaultRole="gestor" />,
    );
    expect(html).not.toContain('aria-invalid');
    expect(html).toMatch(/<option value="gestor" selected="">/);
  });
});
