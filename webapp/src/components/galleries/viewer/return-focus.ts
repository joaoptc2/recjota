'use client';

import { useCallback, useRef } from 'react';

/**
 * Foco de volta ao fechar um diálogo aberto por estado, sem `DialogTrigger` (a foto ampliada, a
 * revisão da escolha, o aviso da foto extra; ESPEC-FASES-2-4 F.6.3 e F.10, "foco devolvido"): o
 * Radix devolve o foco ao gatilho que conhece e, sem gatilho, o foco caía no `body` (quem navega
 * pelo teclado ou pelo leitor de tela voltava ao começo da página). `capture()` guarda o elemento
 * que tinha o foco quando o diálogo abriu (no `onOpenAutoFocus`, que o Radix chama antes de mover
 * o foco para dentro, ou no clique que abre); `onCloseAutoFocus` devolve o foco a ele se ele ainda
 * está na página. Se saiu (a barra de envio some depois do envio), vale o comportamento do Radix.
 */
export function useReturnFocus(): {
  capture: () => void;
  onCloseAutoFocus: (event: Event) => void;
} {
  const target = useRef<HTMLElement | null>(null);
  const capture = useCallback(() => {
    const active = document.activeElement;
    target.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }, []);
  const onCloseAutoFocus = useCallback((event: Event) => {
    const element = target.current;
    target.current = null;
    if (element?.isConnected) {
      event.preventDefault();
      element.focus();
    }
  }, []);
  return { capture, onCloseAutoFocus };
}

/** Pedido de foco no título da grade, válido por pouco tempo (a releitura chega em segundos). */
const HEADING_FOCUS_WINDOW_MS = 15_000;
let headingFocusRequestedAt = 0;

/**
 * "Ver as fotos" ou o PIN certo deram certo (revisão G13-05): a releitura troca o cartão de
 * entrada pela grade e o botão que tinha o foco some, deixando o foco no `body` (convenção
 * "foco-no-body", ARQUITETURA §15). Este pedido faz a grade, ao montar, pôr o foco no próprio
 * título, para quem usa teclado ou leitor de tela saber que a galeria abriu.
 */
export function requestViewerHeadingFocus(now: number = Date.now()): void {
  headingFocusRequestedAt = now;
}

/** A grade acabou de montar depois da entrada? Consome o pedido (vale uma vez, por 15 s). */
export function takeViewerHeadingFocus(now: number = Date.now()): boolean {
  const requested = headingFocusRequestedAt;
  headingFocusRequestedAt = 0;
  return requested > 0 && now - requested < HEADING_FOCUS_WINDOW_MS;
}
