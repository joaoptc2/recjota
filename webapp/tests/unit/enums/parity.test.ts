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
          expect(call(ts, method, value), `${name}::from('${value}')->${method}()`).toEqual(
            expected,
          );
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
