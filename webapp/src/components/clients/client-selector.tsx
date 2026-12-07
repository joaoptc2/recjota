import { buttonClasses } from '@/components/ui/button';
import { Select } from '@/components/ui/form';

/**
 * Seletor de cliente das telas por cliente (TELAS-053, TELAS-054):
 * formulário GET com `?cliente=<ulid>`, enviado pelo botão "Ver". Com
 * `allowAll`, a primeira opção é "Todos os clientes" (valor vazio). Só
 * aparece com mais de um cliente. Diferenças do Laravel (TELAS-384): os
 * outros filtros da URL são mantidos (campos ocultos `keep`), e a troca é
 * pelo botão "Ver", sempre visível, e não ao mudar a opção: no Chromium uma
 * seta ↓ no seletor fechado já muda o valor, e enviar no `change` trocava de
 * página com o foco no `<body>` (WCAG 3.2.2).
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
  if (options.length <= 1) {
    return null;
  }
  return (
    <form method="get" className="flex items-center gap-2">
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
        className="w-auto max-w-64"
      >
        {allowAll && <option value="">Todos os clientes</option>}
        {options.map((option) => (
          <option key={option.ulid} value={option.ulid}>
            {option.name}
          </option>
        ))}
      </Select>
      <button type="submit" className={buttonClasses('secondary', { className: 'px-3 py-2' })}>
        Ver
      </button>
    </form>
  );
}
