'use client';

import Form from 'next/form';
import { useState } from 'react';
import { buttonClasses } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import type { ReportsClientOption } from '@/shared/metrics-view';

/**
 * Seletor de cliente dos relatórios (agência e portal): a mesma forma do `ClientSelector`
 * (lista + "Ver", TELAS-384), mas com o `<Form>` do Next — a troca é uma navegação no
 * navegador, sem recarregar a página, e o "Ver" continua montado com o foco nele (no
 * formulário comum a página recarregava e o foco ia para o `<body>`, WCAG 2.4.3). O período
 * escolhido vai junto (`periodo`, campo oculto). A lista é controlada: quando o cliente da
 * tela muda (o "Ver", o voltar do navegador), ela acompanha sem remontar o formulário.
 * Só aparece com mais de um cliente.
 */
export function ReportsClientSelector({
  action,
  options,
  selectedUlid,
  period,
}: {
  action: string;
  options: readonly ReportsClientOption[];
  selectedUlid: string;
  /** Período atual (`null` = o padrão, fora da URL). */
  period: string | null;
}) {
  const [value, setValue] = useState(selectedUlid);
  const [shown, setShown] = useState(selectedUlid);
  if (shown !== selectedUlid) {
    // O cliente da tela mudou: a lista passa a mostrar o novo (ajuste no render, sem efeito).
    setShown(selectedUlid);
    setValue(selectedUlid);
  }
  if (options.length <= 1) {
    return null;
  }
  return (
    <Form action={action} scroll={false} className="flex min-w-0 items-center gap-2">
      {period !== null && <input type="hidden" name="periodo" value={period} />}
      <label htmlFor="seletor-cliente" className="sr-only">
        Cliente
      </label>
      <Select
        id="seletor-cliente"
        name="cliente"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        className="w-auto min-w-0 max-w-64"
      >
        {options.map((option) => (
          <option key={option.ulid} value={option.ulid}>
            {option.name}
          </option>
        ))}
      </Select>
      <button type="submit" className={buttonClasses('secondary', { className: 'px-3 py-2' })}>
        Ver
      </button>
    </Form>
  );
}
