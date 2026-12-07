'use client';

import { useRef } from 'react';
import { buttonClasses } from '@/components/ui/button';
import { Select } from '@/components/ui/form';

/**
 * Seletor de cliente do "Novo post" (POSTS-167, TELAS-055): cartão com o
 * rótulo visível "Cliente" e a nota de que trocar recomeça o rascunho;
 * envia ao trocar (`?cliente=<ulid>`), e sem JavaScript pelo botão "Ver".
 * Só aparece com mais de um cliente, e some quando o rascunho já foi
 * salvo (o post é de um cliente só).
 */
export function PostClientPicker({
  options,
  selectedUlid,
}: {
  options: ReadonlyArray<{ ulid: string; name: string }>;
  selectedUlid: string;
}) {
  const form = useRef<HTMLFormElement>(null);
  if (options.length <= 1) {
    return null;
  }
  return (
    <form ref={form} method="get" className="card flex flex-wrap items-end gap-3 p-4">
      <div className="min-w-0 max-w-full">
        <label htmlFor="post-client" className="label">
          Cliente
        </label>
        <Select
          id="post-client"
          name="cliente"
          defaultValue={selectedUlid}
          onChange={() => form.current?.requestSubmit()}
          className="max-w-full"
        >
          {options.map((option) => (
            <option key={option.ulid} value={option.ulid}>
              {option.name}
            </option>
          ))}
        </Select>
      </div>
      <noscript>
        <button type="submit" className={buttonClasses('secondary', { className: 'px-3 py-2' })}>
          Ver
        </button>
      </noscript>
      <p className="min-w-0 pb-2.5 text-xs text-slate-500 dark:text-slate-400">
        Trocar o cliente recomeça o rascunho: mídia e contas pertencem a um cliente só.
      </p>
    </form>
  );
}
