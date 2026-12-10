'use client';

import { useEffect } from 'react';
import { fieldNeedsReveal, focusCameFromPointerOnField } from '@/components/ui/focus-reveal';

/**
 * Campo de várias linhas inteiro acima da barra inferior (e abaixo do
 * cabeçalho do painel) ao receber o foco pelo Tab, por `focus()` ou pelo
 * leitor de tela (T-02; docs/ARQUITETURA.md, seção 15). O navegador rola o
 * `<textarea>` só até a linha do cursor aparecer; aqui, se a caixa ficou em
 * parte atrás de uma barra fixa, `scrollIntoView({ block: 'nearest' })` a
 * traz inteira, respeitando o mesmo `scroll-padding` do `html` (B-25). Roda
 * no `focusin`, antes ou depois da rolagem do próprio navegador: se ele rola
 * depois, encontra a caixa já à vista e não mexe.
 *
 * Não rola: fora da faixa em que as barras existem (`scroll-padding` `auto`),
 * com a caixa já inteira na área livre, com o campo maior que a área, dentro
 * de um diálogo (fixo, as barras ficam atrás dele) e quando o foco veio de um
 * clique ou toque no próprio campo (`focusCameFromPointerOnField`). Montado
 * uma vez em cada casca (`AgencyShell`, `PortalShell`).
 */
export function RevealFocusedField() {
  useEffect(() => {
    /** Onde foi o último clique ou toque; uma tecla depois dele zera (o foco veio do teclado). */
    let lastPointerTarget: Node | null = null;

    function onPointerDown(event: PointerEvent): void {
      lastPointerTarget = event.target instanceof Node ? event.target : null;
    }

    function onKeyDown(): void {
      lastPointerTarget = null;
    }

    function onFocusIn(event: FocusEvent): void {
      const field = event.target;
      if (
        !(field instanceof HTMLTextAreaElement) ||
        field.closest('dialog, [role="dialog"]') !== null ||
        focusCameFromPointerOnField(field, lastPointerTarget)
      ) {
        return;
      }
      const html = getComputedStyle(document.documentElement);
      const rect = field.getBoundingClientRect();
      const view = {
        height: window.innerHeight,
        paddingTop: Number.parseFloat(html.scrollPaddingTop),
        paddingBottom: Number.parseFloat(html.scrollPaddingBottom),
      };
      if (fieldNeedsReveal({ top: rect.top, bottom: rect.bottom }, view)) {
        field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, []);
  return null;
}
