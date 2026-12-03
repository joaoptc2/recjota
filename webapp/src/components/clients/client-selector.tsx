'use client';

import { useRef } from 'react';
import { buttonClasses } from '@/components/ui/button';
import { Select } from '@/components/ui/form';

/**
 * Seletor de cliente das telas por cliente (TELAS-053, TELAS-054):
 * formulário GET com `?cliente=<ulid>`, enviado ao trocar a opção. Com
 * `allowAll`, a primeira opção é "Todos os clientes" (valor vazio). Só
 * aparece com mais de um cliente. Diferenças do Laravel (TELAS-384): os
 * outros filtros da URL são mantidos (campos ocultos `keep`) e, sem
 * JavaScript, o botão "Ver" envia o formulário.
 */
export function ClientSelector({
  options,
  selectedUlid,
  allowAll = false,
  keep = {},
  param = 'cliente',
}: {
  options: ReadonlyArray<{ ulid: string; name: string }>;
  selectedUlid: string | null;
  allowAll?: boolean;
  keep?: Record<string, string>;
  param?: string;
}) {
  const form = useRef<HTMLFormElement>(null);
  if (options.length <= 1) {
    return null;
  }
  return (
    <form ref={form} method="get" className="flex items-center gap-2">
      {Object.entries(keep).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <label htmlFor="seletor-cliente" className="sr-only">
        Cliente
      </label>
      <Select
        id="seletor-cliente"
        name={param}
        defaultValue={selectedUlid ?? ''}
        onChange={() => form.current?.requestSubmit()}
        className="w-auto max-w-64"
      >
        {allowAll && <option value="">Todos os clientes</option>}
        {options.map((option) => (
          <option key={option.ulid} value={option.ulid}>
            {option.name}
          </option>
        ))}
      </Select>
      <noscript>
        <button type="submit" className={buttonClasses('secondary', { className: 'px-3 py-2' })}>
          Ver
        </button>
      </noscript>
    </form>
  );
}
