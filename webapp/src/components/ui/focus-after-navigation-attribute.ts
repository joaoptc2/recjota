/**
 * Marca de um link que some (ou vira texto indisponível) com a navegação que ele mesmo faz:
 * quando a tela nova chega com o foco perdido, `FocusAfterNavigation` leva o foco ao elemento
 * `targetId`. Fica fora do módulo `'use client'` para valer também em componentes do servidor
 * (um valor importado de módulo cliente chega ao servidor como referência, não como o texto).
 */
export const FOCUS_AFTER_NAVIGATION_ATTRIBUTE = 'data-focus-after-navigation';

export function focusAfterNavigation(targetId: string): {
  'data-focus-after-navigation': string;
} {
  return { [FOCUS_AFTER_NAVIGATION_ATTRIBUTE]: targetId } as {
    'data-focus-after-navigation': string;
  };
}
