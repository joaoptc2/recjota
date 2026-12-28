'use client';

import type { MouseEvent } from 'react';

/**
 * "Pular para o conteúdo" (TELAS-018, TELAS-380): só aparece ao receber foco do teclado e leva
 * o foco ao `<main id="conteudo">` da casca (painel e portal); o Tab seguinte continua no
 * conteúdo. O `tabindex="-1"` que deixa o `<main>` receber o foco entra só na hora do salto e
 * sai quando o foco deixa o `<main>`: fixo no `<main>`, um clique em qualquer área vazia da tela
 * passaria a focá-lo, e as telas que devolvem o foco ao aviso quando ele se perdeu (no `<body>`)
 * deixariam de fazê-lo. Sem JavaScript, o link segue o `#conteudo` como um link comum.
 */
export function SkipLink() {
  function skip(event: MouseEvent<HTMLAnchorElement>) {
    const target = document.getElementById('conteudo');
    if (target === null) {
      return;
    }
    event.preventDefault();
    target.setAttribute('tabindex', '-1');
    target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true });
    target.focus();
  }

  return (
    // biome-ignore lint/a11y/useValidAnchor: é navegação na própria página (o #conteudo funciona sem JavaScript); o clique só dá o foco ao alvo
    <a
      href="#conteudo"
      onClick={skip}
      className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-slate-900 focus:shadow"
    >
      Pular para o conteúdo
    </a>
  );
}
