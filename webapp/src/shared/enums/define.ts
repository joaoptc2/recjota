/**
 * Base dos enums portados de `../app/Support/Enums` (PHP 8 backed enums).
 *
 * Cada enum é um objeto congelado com os casos (`PostStatus.Draft === 'draft'`)
 * mais funções que recebem o valor como primeiro argumento — o equivalente
 * aos métodos do enum PHP (`$status->label()` vira `PostStatus.label(status)`).
 * O tipo de mesmo nome é a união dos valores (`type PostStatus = 'draft' | ...`).
 *
 * Código puro: roda no servidor, no cliente e no drizzle-kit (os schemas do
 * banco derivam os check constraints de `values`). Por isso só imports
 * relativos aqui, nunca '@/' nem 'server-only'.
 */

/** Tupla não vazia: o formato que `z.enum()` e os check constraints esperam. */
export type EnumValues<V extends string> = readonly [V, ...V[]];

export interface EnumHelpers<V extends string> {
  /** Todos os valores, na ordem de declaração do enum PHP (`cases()`). */
  readonly values: EnumValues<V>;
  /** `true` se `value` é um dos valores do enum. */
  is(value: unknown): value is V;
  /** Como `Enum::from()`: lança `RangeError` se o valor não existe. */
  from(value: unknown): V;
  /** Como `Enum::tryFrom()`: `null` se o valor não existe. */
  tryFrom(value: unknown): V | null;
  /** Rótulo em pt-BR. Enums sem `label()` no PHP devolvem o próprio valor. */
  label(value: V): string;
}

export type DefinedEnum<C extends Record<string, string>> = Readonly<C> & EnumHelpers<C[keyof C]>;

export function defineEnum<const C extends Record<string, string>>(
  name: string,
  cases: C,
  labels?: { readonly [K in C[keyof C]]: string },
): DefinedEnum<C> {
  type V = C[keyof C];
  const values = Object.freeze(Object.values(cases)) as unknown as EnumValues<V>;
  if (values.length === 0) {
    throw new Error(`O enum ${name} precisa de ao menos um caso.`);
  }
  const known = new Set<string>(values);
  const is = (value: unknown): value is V => typeof value === 'string' && known.has(value);

  return Object.freeze({
    ...cases,
    values,
    is,
    from(value: unknown): V {
      if (!is(value)) {
        throw new RangeError(`"${String(value)}" não é um valor válido de ${name}.`);
      }
      return value;
    },
    tryFrom(value: unknown): V | null {
      return is(value) ? value : null;
    },
    label(value: V): string {
      return labels?.[value] ?? value;
    },
  });
}

/** Congela uma lista de valores (devolvida por funções como `allowedTransitions`). */
export function frozenList<V extends string>(...items: V[]): readonly V[] {
  return Object.freeze(items);
}
