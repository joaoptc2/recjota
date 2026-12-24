import { describe, expect, it } from 'vitest';
import {
  nextThemePreference,
  parseThemePreference,
  resolveDark,
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
} from '@/shared/theme';

/** Roda o script do <head> num "navegador" mínimo e devolve o que ele aplicou. */
function runInitScript(options: {
  stored: string | null;
  systemDark: boolean;
  storageThrows?: boolean;
}) {
  const classes = new Set<string>();
  const style: { colorScheme?: string } = {};
  const listeners: Array<() => void> = [];
  const media = {
    matches: options.systemDark,
    addEventListener: (_: string, listener: () => void) => listeners.push(listener),
  };
  const document = {
    documentElement: {
      classList: {
        toggle: (name: string, force: boolean) =>
          force ? classes.add(name) : classes.delete(name),
      },
      style,
    },
  };
  const window = { matchMedia: () => media };
  const localStorage = {
    getItem: (key: string) => {
      if (options.storageThrows) {
        throw new Error('SecurityError');
      }
      return key === THEME_STORAGE_KEY ? options.stored : null;
    },
  };
  new Function('document', 'window', 'localStorage', THEME_INIT_SCRIPT)(
    document,
    window,
    localStorage,
  );
  return {
    dark: classes.has('dark'),
    colorScheme: style.colorScheme,
    isDarkNow: () => classes.has('dark'),
    colorSchemeNow: () => style.colorScheme,
    media,
    listeners,
  };
}

describe('tema claro/escuro', () => {
  it('usa a mesma chave do Laravel e só aceita light/dark', () => {
    expect(THEME_STORAGE_KEY).toBe('recjota:theme');
    expect(parseThemePreference('dark')).toBe('dark');
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference(null)).toBe('system');
    expect(parseThemePreference('azul')).toBe('system');
  });

  it('escuro quando a preferência é dark ou quando segue o sistema escuro', () => {
    expect(resolveDark('dark', false)).toBe(true);
    expect(resolveDark('light', true)).toBe(false);
    expect(resolveDark('system', true)).toBe(true);
    expect(resolveDark('system', false)).toBe(false);
  });

  it('o botão alterna o que está na tela (corrige o 1º clique sem efeito, TELAS-211)', () => {
    expect(nextThemePreference(true)).toBe('light');
    expect(nextThemePreference(false)).toBe('dark');
  });

  it('o script do <head> aplica a classe e o color-scheme antes da pintura', () => {
    expect(runInitScript({ stored: 'dark', systemDark: false })).toMatchObject({
      dark: true,
      colorScheme: 'dark',
    });
    expect(runInitScript({ stored: 'light', systemDark: true })).toMatchObject({
      dark: false,
      colorScheme: 'light',
    });
    expect(runInitScript({ stored: null, systemDark: true })).toMatchObject({ dark: true });
    expect(runInitScript({ stored: null, systemDark: false, storageThrows: true })).toMatchObject({
      dark: false,
    });
  });

  it('sem preferência gravada, acompanha a troca de tema do sistema', () => {
    const run = runInitScript({ stored: null, systemDark: false });
    expect(run.dark).toBe(false);
    run.media.matches = true;
    for (const listener of run.listeners) {
      listener();
    }
    expect(run.isDarkNow()).toBe(true);
    expect(run.colorSchemeNow()).toBe('dark');
  });

  it('com preferência gravada, ignora a troca de tema do sistema', () => {
    const run = runInitScript({ stored: 'light', systemDark: false });
    run.media.matches = true;
    for (const listener of run.listeners) {
      listener();
    }
    expect(run.isDarkNow()).toBe(false);
  });
});
