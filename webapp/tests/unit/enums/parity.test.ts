import { describe, expect, it } from 'vitest';
import * as enums from '@/shared/enums';
import { canDumpLaravel, dumpLaravelEnums, laravelEnums } from './laravel-enums';

type AnyEnum = Record<string, unknown> & {
  values: readonly string[];
  is(value: unknown): boolean;
  from(value: unknown): string;
  tryFrom(value: unknown): string | null;
  label(value: string): string;
};

const tsEnums = enums as unknown as Record<string, AnyEnum | undefined>;

function tsEnum(name: string): AnyEnum {
  const found = tsEnums[name];
  if (found === undefined) {
    throw new Error(`Enum ${name} do Laravel não existe em src/shared/enums`);
  }
  return found;
}

function call(target: AnyEnum, method: string, ...args: unknown[]): unknown {
  const member = target[method];
  if (typeof member !== 'function') {
    throw new Error(`Falta o método ${method}`);
  }
  return (member as (...a: unknown[]) => unknown)(...args);
}

/**
 * Divergências intencionais do webapp, cada uma registrada na ARQUITETURA: o
 * valor que o PHP devolve (conferido, para o teste acusar se o Laravel mudar)
 * e o que o webapp devolve no lugar.
 *
 * - `PostStatus::badgeClasses()` de `canceled` (ARQUITETURA §15, contraste,
 *   B-27): no claro, `text-slate-500` sobre `bg-slate-100` dá 4,35:1, abaixo
 *   dos 4,5:1 da WCAG AA; o webapp usa `text-slate-600` (7:1). O escuro fica.
 * - `PostStatus::allowedTransitions()` de `approved` e `scheduled` (ARQUITETURA
 *   §34, Fase 1 — o organizador): o webapp acrescenta `published` **no fim**,
 *   o "Marcar como publicado" de quem postou à mão no Instagram. Só essas duas
 *   listas mudam, e só pelo acréscimo: a ordem do PHP fica como prefixo.
 */
const DIVERGENCES: Record<
  string,
  Record<string, Record<string, { laravel: unknown; webapp: unknown }>>
> = {
  PostStatus: {
    allowedTransitions: {
      approved: {
        laravel: ['scheduled', 'publishing', 'awaiting_client', 'draft', 'canceled'],
        webapp: ['scheduled', 'publishing', 'awaiting_client', 'draft', 'canceled', 'published'],
      },
      scheduled: {
        laravel: ['publishing', 'awaiting_client', 'approved', 'draft', 'canceled'],
        webapp: ['publishing', 'awaiting_client', 'approved', 'draft', 'canceled', 'published'],
      },
    },
    badgeClasses: {
      canceled: {
        laravel:
          'bg-slate-100 text-slate-500 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-400 dark:ring-slate-400/30',
        webapp:
          'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-400 dark:ring-slate-400/30',
      },
    },
  },
};

describe('paridade dos enums com o Laravel (tests/fixtures/laravel/enums.json)', () => {
  it('existem os mesmos 22 enums', () => {
    expect(Object.keys(laravelEnums)).toHaveLength(22);
    for (const name of Object.keys(laravelEnums)) {
      expect(tsEnums[name], name).toBeDefined();
    }
  });

  describe.each(Object.entries(laravelEnums))('%s', (name, php) => {
    const ts = tsEnum(name);

    it('tem os mesmos casos, com os mesmos valores e na mesma ordem', () => {
      for (const [caseName, value] of Object.entries(php.cases)) {
        expect(ts[caseName], `${name}::${caseName}`).toBe(value);
      }
      expect(ts.values).toEqual(Object.values(php.cases));
    });

    it('from/tryFrom/is aceitam só os valores do enum', () => {
      for (const value of ts.values) {
        expect(ts.is(value)).toBe(true);
        expect(ts.from(value)).toBe(value);
        expect(ts.tryFrom(value)).toBe(value);
      }
      expect(ts.is('valor-inexistente')).toBe(false);
      expect(ts.tryFrom('valor-inexistente')).toBeNull();
      expect(ts.tryFrom(undefined)).toBeNull();
      expect(() => ts.from('valor-inexistente')).toThrow(RangeError);
    });

    for (const [method, perCase] of Object.entries(php.methods)) {
      it(`${method}() responde igual ao PHP para cada caso`, () => {
        for (const [value, expected] of Object.entries(perCase)) {
          const label = `${name}::from('${value}')->${method}()`;
          const divergence = DIVERGENCES[name]?.[method]?.[value];
          if (divergence !== undefined) {
            expect(expected, `${label} no PHP (divergência registrada)`).toEqual(
              divergence.laravel,
            );
            expect(call(ts, method, value), `${label} no webapp`).toEqual(divergence.webapp);
            continue;
          }
          expect(call(ts, method, value), label).toEqual(expected);
        }
      });
    }

    for (const [method, expected] of Object.entries(php.static)) {
      it(`${name}::${method}() devolve o mesmo que o PHP`, () => {
        const member = ts[method];
        const actual = typeof member === 'function' ? call(ts, method) : member;
        expect(actual).toEqual(expected);
      });
    }

    if (!('label' in php.methods)) {
      it('sem label() no PHP: label() devolve o próprio valor', () => {
        for (const value of ts.values) {
          expect(ts.label(value)).toBe(value);
        }
      });
    }
  });

  it('CloudProvider.fromSlug() igual ao PHP', () => {
    for (const [slug, expected] of Object.entries(laravelEnums.CloudProvider?.fromSlug ?? {})) {
      expect(enums.CloudProvider.fromSlug(slug), slug).toBe(expected);
    }
  });

  it.skipIf(!canDumpLaravel)('a fixture está em dia com o código PHP atual', () => {
    // Falhou? Um enum mudou no Laravel: regere a fixture
    // (php scripts/parity/dump-laravel-enums.php > tests/fixtures/laravel/enums.json)
    // e porte a mudança para src/shared/enums.
    expect(dumpLaravelEnums()).toEqual(laravelEnums);
  });
});
