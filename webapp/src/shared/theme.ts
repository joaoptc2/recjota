/**
 * Tema claro/escuro (TELAS-041/042). Mesma chave do Laravel no localStorage
 * (`recjota:theme`, valores `light` | `dark`; ausente = seguir o sistema).
 * Código puro: usado pelo script inline do <head> (aplica o tema antes da
 * primeira pintura, sem o "flash" claro do Laravel, TELAS-212) e pelo botão.
 */

export const THEME_STORAGE_KEY = 'recjota:theme';

export type ThemePreference = 'light' | 'dark' | 'system';

export function parseThemePreference(value: unknown): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}

/** Escuro quando a preferência é `dark`, ou `system` com o sistema escuro. */
export function resolveDark(preference: ThemePreference, systemPrefersDark: boolean): boolean {
  return preference === 'dark' || (preference === 'system' && systemPrefersDark);
}

/**
 * O botão alterna o que está **na tela**: escuro → `light`, claro → `dark`.
 * (No Laravel alternava pela preferência gravada: com o sistema escuro e
 * nada gravado, o primeiro clique gravava `dark` e nada mudava, TELAS-211.)
 */
export function nextThemePreference(currentlyDark: boolean): 'light' | 'dark' {
  return currentlyDark ? 'light' : 'dark';
}

/**
 * Script do <head> (com o nonce do CSP): aplica a classe `dark` e o
 * `color-scheme` antes da pintura e acompanha a troca de tema do sistema
 * enquanto não houver preferência gravada. localStorage indisponível (modo
 * privado restrito) cai no tema do sistema.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var k=${JSON.stringify(
  THEME_STORAGE_KEY,
)},d=document.documentElement,m=window.matchMedia('(prefers-color-scheme: dark)');function p(){try{return localStorage.getItem(k)}catch(e){return null}}function a(){var t=p(),dark=t==='dark'||(t!=='light'&&m.matches);d.classList.toggle('dark',dark);d.style.colorScheme=dark?'dark':'light'}a();m.addEventListener('change',function(){var t=p();if(t!=='light'&&t!=='dark')a()})}catch(e){}})();`;
