'use client';

import { useEffect } from 'react';
import { FOCUS_AFTER_NAVIGATION_ATTRIBUTE } from './focus-after-navigation-attribute';

/**
 * Foco depois de um link que some com a navegação (docs/ARQUITETURA.md,
 * seção 15, "Foco em controle que fica indisponível"). Exemplos: "Limpar
 * filtros" só existe com filtro; "Próxima" da paginação e a seta "Próximo
 * período" do calendário viram texto indisponível na última página ou no fim
 * da faixa. Quem os ativava pelo teclado ficava com o foco no `<body>` da tela
 * nova e recomeçava do topo.
 *
 * O link marca `data-focus-after-navigation="<id>"`. Quando o endereço do
 * link chega (a tela nova já está montada: o roteador troca o endereço no
 * mesmo commit), se o foco se perdeu (está no `<body>`), ele vai para o
 * elemento `<id>` — o mesmo link, se ele continua lá, ou quem ficou no lugar
 * dele. Se a pessoa já foi para outro controle, nada muda. Montado uma vez,
 * na casca do painel (`AgencyShell`): não depende de o trecho ser recriado.
 * Sem JavaScript o link recarrega a página, como qualquer outro.
 *
 * O mesmo vale para o Voltar e o Avançar do navegador (TELAS-422): a tela do
 * endereço anterior pode trocar o elemento que estava com o foco por outro com
 * o mesmo `id` (ex.: a "Próxima" indisponível da última página volta a ser
 * link). Se o foco cair no `<body>` depois do `popstate`, ele vai para o
 * elemento com o `id` de quem o tinha; se a pessoa for para outro controle,
 * nada muda.
 */

/** Quanto esperar a tela do link chegar antes de desistir (rede lenta). */
const GIVE_UP_AFTER_MS = 15_000;

/** Pedido pendente: o endereço do link clicado e quem recebe o foco quando ele chegar. */
let pending: { href: string; targetId: string; deadline: number } | null = null;
let frame = 0;
let mounted = 0;

/** Voltar/Avançar: quem tinha o foco (o elemento e o `id`) quando o endereço mudou. */
let restore: { targetId: string; element: Element; deadline: number } | null = null;
let restoreFrame = 0;

function currentHref(): string {
  return `${window.location.pathname}${window.location.search}`;
}

function linkHref(link: HTMLAnchorElement): string {
  const url = new URL(link.href, window.location.href);
  return `${url.pathname}${url.search}`;
}

function focusIsLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}

/** Confere a chegada a cada quadro até ela acontecer ou o prazo vencer. */
function watch(): void {
  frame = 0;
  if (pending === null) {
    return;
  }
  if (performance.now() > pending.deadline) {
    pending = null;
    return;
  }
  if (pending.href === currentHref()) {
    const target = document.getElementById(pending.targetId);
    if (target !== null) {
      pending = null;
      if (focusIsLost()) {
        target.focus();
      }
      return;
    }
  }
  frame = requestAnimationFrame(watch);
}

function onClick(event: MouseEvent): void {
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
  const link = event.target.closest<HTMLAnchorElement>(`a[${FOCUS_AFTER_NAVIGATION_ATTRIBUTE}]`);
  const targetId = link?.getAttribute(FOCUS_AFTER_NAVIGATION_ATTRIBUTE);
  if (!link || !targetId) {
    // Outro link ou controle: um pedido antigo não pode roubar o foco depois.
    pending = null;
    return;
  }
  const href = linkHref(link);
  if (href === currentHref()) {
    return;
  }
  pending = { href, targetId, deadline: performance.now() + GIVE_UP_AFTER_MS };
  if (frame === 0) {
    frame = requestAnimationFrame(watch);
  }
}

/**
 * Depois do Voltar/Avançar, a cada quadro: o foco caiu no `<body>` (o elemento foi trocado
 * pela tela do outro endereço) → vai para quem tem o mesmo `id`; a pessoa foi para outro
 * controle → desiste; até o prazo (a tela pode chegar devagar).
 */
function watchRestore(): void {
  restoreFrame = 0;
  if (restore === null) {
    return;
  }
  if (performance.now() > restore.deadline) {
    restore = null;
    return;
  }
  if (focusIsLost()) {
    const target = document.getElementById(restore.targetId);
    if (target !== null) {
      restore = null;
      target.focus();
      return;
    }
  } else if (document.activeElement !== restore.element) {
    restore = null;
    return;
  }
  restoreFrame = requestAnimationFrame(watchRestore);
}

function onPopState(): void {
  const active = document.activeElement;
  restore =
    active === null || active === document.body || active.id === ''
      ? null
      : { targetId: active.id, element: active, deadline: performance.now() + GIVE_UP_AFTER_MS };
  if (restore !== null && restoreFrame === 0) {
    restoreFrame = requestAnimationFrame(watchRestore);
  }
}

export function FocusAfterNavigation() {
  useEffect(() => {
    if (mounted++ === 0) {
      document.addEventListener('click', onClick, true);
      window.addEventListener('popstate', onPopState);
    }
    return () => {
      if (--mounted === 0) {
        document.removeEventListener('click', onClick, true);
        window.removeEventListener('popstate', onPopState);
        cancelAnimationFrame(frame);
        cancelAnimationFrame(restoreFrame);
        frame = 0;
        restoreFrame = 0;
        pending = null;
        restore = null;
      }
    };
  }, []);
  return null;
}
