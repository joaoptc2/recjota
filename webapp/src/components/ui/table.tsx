import type { ReactNode } from 'react';
import { cn } from './cn';

/**
 * Tabela responsiva: a partir de 768 px é uma `<table>`; abaixo vira uma
 * lista de cartões (cada linha um cartão, cada coluna "rótulo: valor"),
 * porque tabela larga no celular obriga a rolar de lado. Sem linhas, mostra
 * o estado vazio recebido (que diz o próximo passo).
 */
export interface TableColumn<Row> {
  key: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  /** No cartão do celular vira o título (sem rótulo). */
  primary?: boolean;
  /** Não aparece no cartão do celular. */
  hideOnMobile?: boolean;
  align?: 'left' | 'right';
  className?: string;
}

export interface TableProps<Row> {
  columns: readonly TableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** Descrição para leitor de tela (`<caption>`). */
  caption: string;
  empty: ReactNode;
  className?: string;
}

/** Colunas do cartão do celular: título primeiro, ocultas fora. */
export function mobileColumns<Row>(columns: readonly TableColumn<Row>[]) {
  const visible = columns.filter((column) => !column.hideOnMobile);
  const primary = visible.find((column) => column.primary) ?? visible[0];
  return { primary, details: visible.filter((column) => column !== primary) };
}

export function Table<Row>({ columns, rows, rowKey, caption, empty, className }: TableProps<Row>) {
  if (rows.length === 0) {
    return <div className={cn('card', className)}>{empty}</div>;
  }
  const { primary, details } = mobileColumns(columns);

  return (
    <div className={className}>
      <div className="card hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={cn(
                    'px-4 py-3 font-medium',
                    column.align === 'right' && 'text-right',
                    column.className,
                  )}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className={cn(
                      'px-4 py-3 align-middle',
                      column.align === 'right' && 'text-right',
                      column.className,
                    )}
                  >
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="space-y-2 md:hidden" aria-label={caption}>
        {rows.map((row) => (
          <li key={rowKey(row)} className="card p-4">
            {primary && <div className="text-sm font-medium">{primary.cell(row)}</div>}
            {details.length > 0 && (
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                {details.map((column) => (
                  <div key={column.key} className="contents">
                    <dt className="text-slate-500 dark:text-slate-400">{column.header}</dt>
                    <dd className="min-w-0 text-right">{column.cell(row)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
