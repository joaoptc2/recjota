'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { FOCUS_AFTER_LOGIN_COOKIE } from '@/shared/focus-after-login';

/**
 * Foco do teclado depois de entrar (ARQUITETURA §15, "Foco em controle que fica indisponível"):
 * o "Entrar" (ou o "Criar conta" do convite e do primeiro acesso) some com a navegação para o
 * painel, o portal ou o destino do `?voltar=`, e o foco caía no `<body>` — quem usa teclado ou
 * leitor de tela recomeçava do topo sem saber onde chegou. A Server Action que cria a sessão grava
 * o cookie curto `FOCUS_AFTER_LOGIN_COOKIE` com o caminho de destino; este componente, montado
 * uma vez no layout raiz, confere o cookie a cada troca de endereço, apaga-o e, na tela do destino,
 * se o foco se perdeu, leva o foco ao título da página (o `<h1>` do conteúdo; sem ele, ao
 * `<main>`), como o `FocusAfterNavigation` faz com os links que somem. Quem já foi para outro
 * controle continua onde está; outra página aberta antes da do destino só descarta o cookie.
 */

/** Quanto esperar o título da tela nova aparecer antes de desistir. */
const GIVE_UP_AFTER_MS = 10_000;

/** O destino gravado pelo login, ou `null` sem o cookie. */
function focusCookieDestination(): string | null {
  const prefix = `${FOCUS_AFTER_LOGIN_COOKIE}=`;
  const part = document.cookie
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(prefix));
  if (part === undefined) {
    return null;
  }
  try {
    return decodeURIComponent(part.slice(prefix.length));
  } catch {
    return '';
  }
}

function currentHref(): string {
  return `${window.location.pathname}${window.location.search}`;
}

function clearFocusCookie(): void {
  // Os mesmos atributos da gravação (Path e, em contexto seguro, Secure): sem eles o navegador
  // ignora a remoção de um cookie `secure`.
  const secure = window.isSecureContext ? '; Secure' : '';
  // biome-ignore lint/suspicious/noDocumentCookie: a Cookie Store API não existe no Safari do iPhone antigo nem no Firefox; o valor é fixo
  document.cookie = `${FOCUS_AFTER_LOGIN_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax${secure}`;
}

function focusIsLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}

/** O título da página: o `<h1>` do conteúdo (o do painel é `sr-only` no celular, mas focável). */
function pageTitle(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>('main h1') ??
    document.querySelector<HTMLElement>('h1') ??
    document.querySelector<HTMLElement>('main')
  );
}

function focusPageTitle(): boolean {
  const target = pageTitle();
  if (target === null) {
    return false;
  }
  if (!target.hasAttribute('tabindex')) {
    // Alvo do script, fora da ordem do Tab.
    target.tabIndex = -1;
  }
  target.focus();
  return true;
}

export function FocusAfterLogin() {
  const pathname = usePathname();
  // biome-ignore lint/correctness/useExhaustiveDependencies: confere o cookie a cada troca de endereço
  useEffect(() => {
    const destination = focusCookieDestination();
    if (destination === null) {
      return;
    }
    clearFocusCookie();
    if (destination !== currentHref()) {
      // Outra página abriu antes da do login (ou o destino redirecionou): só descarta o aviso.
      return;
    }
    const deadline = performance.now() + GIVE_UP_AFTER_MS;
    let frame = 0;
    const watch = () => {
      frame = 0;
      if (!focusIsLost() || performance.now() > deadline) {
        return;
      }
      if (focusPageTitle()) {
        return;
      }
      frame = requestAnimationFrame(watch);
    };
    watch();
    return () => {
      if (frame !== 0) {
        cancelAnimationFrame(frame);
      }
    };
  }, [pathname]);
  return null;
}
