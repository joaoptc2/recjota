import { buttonClasses } from '@/components/ui/button';
import { Select } from '@/components/ui/form';

/**
 * Seletor de cliente do "Novo post" (POSTS-167, TELAS-055): cartão com o
 * rótulo visível "Cliente", o botão "Trocar" e a nota de que trocar
 * recomeça o rascunho (`?cliente=<ulid>`). Só aparece com mais de um
 * cliente, e some quando o rascunho já foi salvo (o post é de um cliente
 * só).
 *
 * A troca é pelo botão, não ao mudar a lista: no Chromium uma seta ↓ no
 * seletor fechado já muda o valor, e enviar no `change` recarregava a página
 * com o foco no `<body>` (WCAG 3.2.2) — quem usa o teclado nem chegava ao
 * cliente que queria. Funciona igual sem JavaScript.
 */
export function PostClientPicker({
  options,
  selectedUlid,
}: {
  options: ReadonlyArray<{ ulid: string; name: string }>;
  selectedUlid: string;
}) {
  if (options.length <= 1) {
    return null;
  }
  return (
    <form method="get" className="card flex flex-wrap items-end gap-3 p-4">
      <div className="min-w-0 max-w-full">
        <label htmlFor="post-client" className="label">
          Cliente
        </label>
        <Select id="post-client" name="cliente" defaultValue={selectedUlid} className="max-w-full">
          {options.map((option) => (
            <option key={option.ulid} value={option.ulid}>
              {option.name}
            </option>
          ))}
        </Select>
      </div>
      <button
        type="submit"
        className={buttonClasses('secondary', { className: 'px-3 py-2' })}
        aria-describedby="post-client-note"
      >
        Trocar
      </button>
      <p
        id="post-client-note"
        className="min-w-0 pb-2.5 text-xs text-slate-500 dark:text-slate-400"
      >
        Trocar o cliente recomeça o rascunho: mídia e contas pertencem a um cliente só.
      </p>
    </form>
  );
}
