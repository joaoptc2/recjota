/**
 * Campo de várias linhas inteiro na área livre ao receber o foco (T-02;
 * docs/ARQUITETURA.md, seção 15, "Foco nunca atrás das barras fixas").
 * Funções puras, testadas em `tests/unit/ui/focus-reveal.test.ts`; quem as
 * usa é `RevealFocusedField`, montado nas cascas do painel e do portal.
 *
 * O `scroll-padding` do `html` (B-25) faz o navegador deixar o elemento
 * focado entre o cabeçalho e a barra inferior. Para o `<textarea>`, porém, o
 * Chromium rola só até a **linha do cursor** aparecer, não até a caixa
 * inteira: perto do fim da página, o "Novo comentário" ficava com metade
 * atrás da barra. A área livre é a que o próprio `scroll-padding` define, lido
 * do `html`: só existe na faixa de largura em que as barras existem (fora
 * dela o valor é `auto` e nada muda).
 */

/** A caixa do campo na janela (`getBoundingClientRect`). */
export interface FieldBox {
  top: number;
  bottom: number;
}

/** A janela e o `scroll-padding` do `html`, em px (`auto` chega como `NaN`). */
export interface FocusView {
  height: number;
  paddingTop: number;
  paddingBottom: number;
}

function px(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * O campo focado precisa ser trazido para a área livre: há barra nesta
 * largura (algum `scroll-padding`), a caixa cabe inteira na área livre e uma
 * parte dela está fora — atrás do cabeçalho ou da barra inferior, ou além da
 * janela. Campo maior que a área livre fica com o que o navegador fez (a
 * linha do cursor à vista); campo já inteiro na área livre não rola.
 */
export function fieldNeedsReveal(box: FieldBox, view: FocusView): boolean {
  const top = px(view.paddingTop);
  const bottom = px(view.paddingBottom);
  if (top === 0 && bottom === 0) {
    return false;
  }
  const areaTop = top;
  const areaBottom = view.height - bottom;
  if (box.bottom - box.top > areaBottom - areaTop) {
    return false;
  }
  // Meio pixel de tolerância: as posições vêm fracionadas (zoom, rem).
  return box.top < areaTop - 0.5 || box.bottom > areaBottom + 0.5;
}

/**
 * O foco veio de um clique ou toque no próprio campo: a página não rola. A
 * pessoa já vê o ponto em que tocou, e o foco chega no `mousedown`: rolar
 * com o botão ainda apertado move o texto sob o ponteiro, e o cursor vai
 * parar onde o ponteiro ficou ao soltar (outra linha), não onde a pessoa
 * clicou — a digitação entra no lugar errado (sonda da T-02: clique na 1ª
 * linha de um rascunho, a página rolou 21 px e o cursor foi para a 2ª). O
 * clique no rótulo, que só move o foco, não conta: o campo pode estar
 * encoberto.
 */
export function focusCameFromPointerOnField(
  field: { contains(other: unknown): boolean },
  lastPointerTarget: unknown,
): boolean {
  return (
    lastPointerTarget !== null &&
    lastPointerTarget !== undefined &&
    field.contains(lastPointerTarget)
  );
}
