'use client';

import { useEffect } from 'react';

/**
 * Foco depois de um link que some com a navegação (docs/ARQUITETURA.md,
 * seção 15, "Foco em controle que fica indisponível"): "Limpar filtros" só
 * existe com filtro, e quem o ativava pelo teclado ficava com o foco no
 * `<body>` da tela nova (recomeçando do topo). O link marca
 * `data-focus-after-navigation="<id>"`; este componente, montado no trecho
 * que é recriado pela navegação (o formulário dos filtros, com `key` no
 * estado), leva o foco ao elemento `<id>` quando a tela do endereço do link
 * chega. Sem JavaScript o link recarrega a página, como qualquer outro.
 */

export const FOCUS_AFTER_NAVIGATION_ATTRIBUTE = 'data-focus-after-navigation';

/** Pedido pendente: o endereço do link clicado e quem recebe o foco quando ele chegar. */
let pending: { href: string; targetId: string } | null = null;

function currentHref(): string {
  return `${window.location.pathname}${window.location.search}`;
}

function linkHref(link: HTMLAnchorElement): string {
  const url = new URL(link.href, window.location.href);
  return `${url.pathname}${url.search}`;
}

function focusIfArrived(): boolean {
  if (pending === null || pending.href !== currentHref()) {
    return false;
  }
  const target = document.getElementById(pending.targetId);
  if (target === null) {
    return false;
  }
  pending = null;
  target.focus();
  return true;
}

export function FocusAfterNavigation() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      ) {
        return;
      }
      const link = event.target.closest<HTMLAnchorElement>(
        `a[${FOCUS_AFTER_NAVIGATION_ATTRIBUTE}]`,
      );
      const targetId = link?.getAttribute(FOCUS_AFTER_NAVIGATION_ATTRIBUTE);
      if (link && targetId) {
        pending = { href: linkHref(link), targetId };
      }
    };
    document.addEventListener('click', onClick, true);
    // Montado de novo pela navegação: se ela veio do link marcado, o foco vai ao destino (o
    // endereço pode ser trocado pelo roteador logo depois da montagem: confere de novo no
    // quadro seguinte).
    let frame = 0;
    if (!focusIfArrived()) {
      frame = requestAnimationFrame(() => {
        focusIfArrived();
      });
    }
    return () => {
      document.removeEventListener('click', onClick, true);
      cancelAnimationFrame(frame);
    };
  }, []);
  return null;
}
