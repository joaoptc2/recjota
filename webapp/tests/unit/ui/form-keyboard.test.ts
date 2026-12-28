import { describe, expect, it } from 'vitest';
import { isFocusUnclaimed, isImplicitSubmission } from '@/components/ui/form-keyboard';

/**
 * Teclado e foco do composer (ARQUITETURA §18): o Enter num campo de linha
 * única não é o "Salvar rascunho", e a resposta do salvamento só move o foco
 * que se perdeu (nunca o de quem voltou a escrever na legenda).
 */

const form = { tagName: 'FORM' };
const otherForm = { tagName: 'FORM' };

function input(type: string, owner: unknown = form) {
  return { tagName: 'INPUT', type, form: owner };
}

function enter(target: unknown, isComposing = false) {
  return { key: 'Enter', isComposing, target };
}

describe('envio implícito (Enter num campo de linha única)', () => {
  it('Enter numa caixa de seleção, data ou campo de texto do formulário é envio implícito', () => {
    for (const type of [
      'checkbox',
      'radio',
      'datetime-local',
      'date',
      'text',
      'search',
      'number',
    ]) {
      expect(isImplicitSubmission(enter(input(type)), form), type).toBe(true);
    }
    // O `type` do DOM já vem em minúsculas; o atributo escrito à mão também vale.
    expect(isImplicitSubmission(enter(input('Checkbox')), form)).toBe(true);
  });

  it('Enter que aciona o próprio controle (botões, arquivo, cor) não é envio implícito', () => {
    for (const type of ['submit', 'button', 'reset', 'image', 'file', 'color']) {
      expect(isImplicitSubmission(enter(input(type)), form), type).toBe(false);
    }
    expect(isImplicitSubmission(enter({ tagName: 'BUTTON', type: 'submit', form }), form)).toBe(
      false,
    );
  });

  it('textarea (quebra de linha), select, outra tecla, IME compondo e campo de outro formulário ficam como estão', () => {
    expect(isImplicitSubmission(enter({ tagName: 'TEXTAREA', type: 'textarea', form }), form)).toBe(
      false,
    );
    expect(isImplicitSubmission(enter({ tagName: 'SELECT', type: 'select-one', form }), form)).toBe(
      false,
    );
    expect(
      isImplicitSubmission({ key: ' ', isComposing: false, target: input('checkbox') }, form),
    ).toBe(false);
    expect(isImplicitSubmission(enter(input('text'), true), form)).toBe(false);
    expect(isImplicitSubmission(enter(input('text', otherForm)), form)).toBe(false);
    expect(isImplicitSubmission(enter(null), form)).toBe(false);
    expect(isImplicitSubmission(enter('INPUT'), form)).toBe(false);
  });
});

describe('foco livre depois da resposta do salvamento', () => {
  /** Nó mínimo: `contains` como o do DOM (o próprio nó e os descendentes). */
  interface FakeNode {
    name: string;
    parent: FakeNode | null;
    contains(other: FakeNode | null): boolean;
  }
  function node(name: string, parent: FakeNode | null = null): FakeNode {
    const self: FakeNode = {
      name,
      parent,
      contains(other) {
        for (let current = other; current !== null; current = current.parent) {
          if (current === self) {
            return true;
          }
        }
        return false;
      },
    };
    return self;
  }
  const body = node('body');
  const button = node('salvar', body);
  const region = node('retorno', body);
  const alert = node('alerta', region);
  const caption = node('legenda', body);

  it('sem dono (null ou o <body>, onde cai o foco do botão desabilitado): pode mover', () => {
    expect(isFocusUnclaimed(null, body, [button, region])).toBe(true);
    expect(isFocusUnclaimed(body, body, [button, region])).toBe(true);
  });

  it('no próprio botão ou dentro da região do retorno: pode mover', () => {
    expect(isFocusUnclaimed(button, body, [button, region])).toBe(true);
    expect(isFocusUnclaimed(region, body, [button, region])).toBe(true);
    expect(isFocusUnclaimed(alert, body, [button, region])).toBe(true);
  });

  it('em outro controle (a legenda, onde a pessoa voltou a escrever): fica onde está', () => {
    expect(isFocusUnclaimed(caption, body, [button, region])).toBe(false);
    expect(isFocusUnclaimed(caption, body, [null, region])).toBe(false);
  });
});
