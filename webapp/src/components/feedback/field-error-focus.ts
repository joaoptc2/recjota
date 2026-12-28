/**
 * Recusa com erro de campo (ARQUITETURA §15, "Erro de campo depois do envio"): o servidor
 * recusou um campo e o erro aparece só embaixo dele. Sem mais nada, no celular o campo ficava
 * acima da área visível (o botão de envio é o último do formulário longo) e quem tocou o botão
 * não via nada mudar; e o leitor de tela não anunciava nada (o erro do campo não está numa região
 * viva). A regra é uma só: o foco vai ao **primeiro campo inválido** (`aria-invalid="true"`), com
 * o rótulo, o campo e o erro rolados para a área visível (respeitando o `scroll-padding` das
 * barras fixas). O leitor de tela lê o rótulo, "inválido" e o erro (`aria-describedby`). Só
 * quando o foco não foi para outro lugar enquanto o servidor respondia: quem já está digitando
 * em outro controle continua onde está.
 *
 * Código de navegador sem React (o `useConnectedActionState`, a fila e o link mágico o usam).
 */

/** A recusa traz erro em algum campo (fora o `_form`, que é o erro geral do formulário). */
export function hasFieldErrors(state: unknown): boolean {
  if (state === null || typeof state !== 'object') {
    return false;
  }
  const { ok, errors } = state as { ok?: unknown; errors?: unknown };
  if (ok !== false || errors === null || typeof errors !== 'object') {
    return false;
  }
  return Object.entries(errors as Record<string, unknown>).some(
    ([field, messages]) => field !== '_form' && Array.isArray(messages) && messages.length > 0,
  );
}

/** Ninguém levou o foco a outro controle desde o envio: ele está no `<body>` ou onde estava. */
export function focusUnclaimedSince(atSubmit: ReadonlyArray<Element | null>): boolean {
  const active = document.activeElement;
  return (
    active === null ||
    active === document.body ||
    atSubmit.some((element) => element !== null && element === active)
  );
}

function revealElement(element: Element | null | undefined): void {
  element?.scrollIntoView({ block: 'nearest' });
}

/**
 * Leva o foco ao primeiro campo inválido dentro de `root` e mostra o rótulo, o campo e o erro
 * dele (nessa ordem: subindo, o rótulo fica no topo; descendo, o erro fica embaixo e o campo,
 * logo acima). Devolve se achou o campo.
 */
export function focusFirstInvalidField(root: ParentNode | null): boolean {
  const field = root?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? null;
  if (field === null) {
    return false;
  }
  field.focus({ preventScroll: true });
  const labels = 'labels' in field ? (field as HTMLInputElement).labels : null;
  revealElement(labels?.[0]);
  revealElement(field);
  const describedBy = field.getAttribute('aria-describedby')?.split(/\s+/).filter(Boolean) ?? [];
  for (const id of describedBy) {
    revealElement(document.getElementById(id));
  }
  return true;
}
