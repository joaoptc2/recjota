import type { KeyboardEvent } from 'react';

/**
 * Teclado e foco em formulários longos (o composer de post). Funções puras
 * (testadas em `tests/unit/ui/form-keyboard.test.ts`) mais o manipulador
 * pronto para o `onKeyDown` do `<form>`.
 */

/** Tipos de `<input>` em que o Enter aciona o próprio controle (não é envio implícito). */
const ENTER_ACTIVATES_CONTROL: ReadonlySet<string> = new Set([
  'button',
  'color',
  'file',
  'image',
  'reset',
  'submit',
]);

interface KeyLike {
  key: string;
  isComposing: boolean;
  target: unknown;
}

/**
 * O Enter que faria o envio implícito do formulário: Enter (fora da
 * composição de um IME) num `<input>` do próprio formulário cujo tipo não é
 * um botão. Caixa de seleção, data, número e campos de texto entram; o
 * `<textarea>` (quebra de linha), o `<select>` e os botões, não.
 */
export function isImplicitSubmission(event: KeyLike, form: unknown): boolean {
  if (event.key !== 'Enter' || event.isComposing) {
    return false;
  }
  const target = event.target as { tagName?: unknown; type?: unknown; form?: unknown } | null;
  if (target === null || typeof target !== 'object' || target.tagName !== 'INPUT') {
    return false;
  }
  return target.form === form && !ENTER_ACTIVATES_CONTROL.has(String(target.type).toLowerCase());
}

/**
 * `onKeyDown` do `<form>`: o Enter num campo de linha única não envia o
 * formulário. O envio sai só do clique (ou da tecla) no botão de envio. Um
 * campo pode tratar o próprio Enter antes (a busca da biblioteca busca); este
 * manipulador roda depois, na subida do evento.
 */
export function preventImplicitSubmit(event: KeyboardEvent<HTMLFormElement>): void {
  if (
    isImplicitSubmission(
      { key: event.key, isComposing: event.nativeEvent.isComposing, target: event.target },
      event.currentTarget,
    )
  ) {
    event.preventDefault();
  }
}

/**
 * O foco está livre para ser movido: ninguém o tem (`null` ou o `<body>`,
 * para onde vai o foco de um botão que fica desabilitado) ou ele está num dos
 * `owners` (ou dentro deles). Quem já está em outro controle, por exemplo
 * voltou a escrever na legenda enquanto o salvamento corria, continua lá.
 */
export function isFocusUnclaimed<T extends { contains(other: T | null): boolean }>(
  active: T | null,
  body: T | null,
  owners: ReadonlyArray<T | null>,
): boolean {
  if (active === null || active === body) {
    return true;
  }
  return owners.some((owner) => owner?.contains(active) === true);
}
