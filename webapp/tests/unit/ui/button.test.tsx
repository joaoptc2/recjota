import type { MouseEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Button, unavailableProps } from '@/components/ui/button';

/**
 * Controle indisponível sem tirar o foco (ARQUITETURA §15): o botão que fica
 * indisponível com o foco nele (envio em andamento, seta na ponta, seleção
 * vazia) usa `aria-disabled` em vez do atributo `disabled` — que faz o
 * navegador largar o foco no `<body>` — e recusa a ativação.
 */

function fakeClick() {
  return { preventDefault: vi.fn() } as unknown as MouseEvent<HTMLButtonElement> & {
    preventDefault: ReturnType<typeof vi.fn>;
  };
}

describe('Button', () => {
  it('pendente: texto de espera, aria-disabled e aria-busy, sem o atributo disabled', () => {
    const html = renderToStaticMarkup(
      <Button type="submit" pending pendingLabel="Salvando…">
        Salvar
      </Button>,
    );
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toMatch(/\sdisabled=""/);
    expect(html).toContain('Salvando…');
    expect(html).not.toContain('Salvar<');
  });

  it('disabled sem focusableWhenDisabled continua o atributo de sempre (fora da ordem do Tab)', () => {
    const html = renderToStaticMarkup(<Button disabled>Enviar</Button>);
    expect(html).toMatch(/\sdisabled=""/);
    expect(html).not.toContain('aria-disabled');
  });

  it('disabled com focusableWhenDisabled: focável e indisponível (aria-disabled)', () => {
    const html = renderToStaticMarkup(
      <Button disabled focusableWhenDisabled>
        Próxima
      </Button>,
    );
    expect(html).toContain('aria-disabled="true"');
    expect(html).not.toMatch(/\sdisabled=""/);
  });

  it('disponível: sem aria-disabled nem disabled', () => {
    const html = renderToStaticMarkup(<Button focusableWhenDisabled>Próxima</Button>);
    expect(html).not.toContain('disabled');
  });
});

describe('unavailableProps', () => {
  it('indisponível: o clique (também o do Enter, do Espaço e do envio implícito) é recusado e o onClick não roda', () => {
    const onClick = vi.fn();
    const props = unavailableProps<HTMLButtonElement>(true, onClick);
    expect(props['aria-disabled']).toBe(true);
    const event = fakeClick();
    props.onClick?.(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('disponível: repassa o onClick como veio, sem aria-disabled', () => {
    const onClick = vi.fn();
    const props = unavailableProps<HTMLButtonElement>(false, onClick);
    expect(props).toEqual({ onClick });
    const event = fakeClick();
    props.onClick?.(event);
    expect(onClick).toHaveBeenCalledWith(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(unavailableProps(false)).toEqual({});
  });
});
