import { describe, expect, it } from 'vitest';
import { fieldNeedsReveal, focusCameFromPointerOnField } from '@/components/ui/focus-reveal';

/**
 * Campo de várias linhas inteiro na área livre ao receber o foco (T-02;
 * ARQUITETURA §15). Os números são os do celular de 390 × 844 no painel:
 * `scroll-padding-top` 60 px (cabeçalho de 56 px + folga), `-bottom` 72 px
 * (barra de 68 px + folga) — área livre de 60 a 772. O comportamento no
 * navegador está no e2e `layout.spec.ts`: "celular: o campo de várias linhas
 * focado pelo Tab…".
 */

const painel = { height: 844, paddingTop: 60, paddingBottom: 72 };

describe('fieldNeedsReveal', () => {
  it('"Novo comentário" com metade atrás da barra (o caso medido: 740 a 836) é trazido', () => {
    expect(fieldNeedsReveal({ top: 740, bottom: 836 }, painel)).toBe(true);
  });

  it('caixa em parte sob o cabeçalho (subindo com Shift+Tab) é trazida', () => {
    expect(fieldNeedsReveal({ top: 30, bottom: 126 }, painel)).toBe(true);
  });

  it('caixa ainda fora da janela (abaixo) é trazida', () => {
    expect(fieldNeedsReveal({ top: 900, bottom: 996 }, painel)).toBe(true);
  });

  it('caixa inteira na área livre não rola (nem por fração de pixel)', () => {
    expect(fieldNeedsReveal({ top: 60, bottom: 772 }, painel)).toBe(false);
    expect(fieldNeedsReveal({ top: 400, bottom: 496 }, painel)).toBe(false);
    expect(fieldNeedsReveal({ top: 59.7, bottom: 772.4 }, painel)).toBe(false);
  });

  it('campo maior que a área livre fica com o que o navegador fez (a linha do cursor)', () => {
    expect(fieldNeedsReveal({ top: 500, bottom: 1300 }, painel)).toBe(false);
  });

  it('portal: só a barra inferior (o topo vem `auto`, NaN)', () => {
    const portal = { height: 844, paddingTop: Number.NaN, paddingBottom: 72 };
    expect(fieldNeedsReveal({ top: 702, bottom: 798 }, portal)).toBe(true);
    expect(fieldNeedsReveal({ top: 0, bottom: 96 }, portal)).toBe(false);
  });

  it('sem barras nesta largura (`scroll-padding` `auto` nos dois) nada rola', () => {
    const desktop = { height: 900, paddingTop: Number.NaN, paddingBottom: Number.NaN };
    expect(fieldNeedsReveal({ top: 850, bottom: 946 }, desktop)).toBe(false);
  });
});

describe('focusCameFromPointerOnField', () => {
  const inner = { id: 'dentro' };
  const field = { contains: (other: unknown) => other === field || other === inner };

  it('clique ou toque no próprio campo não rola', () => {
    expect(focusCameFromPointerOnField(field, field)).toBe(true);
    expect(focusCameFromPointerOnField(field, inner)).toBe(true);
  });

  it('foco pelo teclado (sem toque desde a última tecla) ou pelo rótulo rola se preciso', () => {
    expect(focusCameFromPointerOnField(field, null)).toBe(false);
    expect(focusCameFromPointerOnField(field, { id: 'rótulo' })).toBe(false);
  });
});
