import { Field, fieldA11y, Select } from '@/components/ui/form';

/**
 * Campo "Cliente" dos formulários de planejamento (campanha, briefing,
 * evento): os clientes que a pessoa alcança, por nome. Sem cliente sugerido,
 * a primeira opção pede a escolha (vazia: o servidor responde no campo).
 */
export function ClientField({
  id,
  name,
  options,
  defaultValue,
  errors,
  hint,
}: {
  id: string;
  name: string;
  options: ReadonlyArray<{ ulid: string; name: string }>;
  defaultValue: string;
  errors?: readonly string[];
  hint?: string;
}) {
  return (
    <Field id={id} label="Cliente" errors={errors} hint={hint} className="min-w-0">
      <Select
        {...fieldA11y(id, errors)}
        name={name}
        defaultValue={defaultValue}
        aria-required="true"
        className="w-full max-w-full"
      >
        {defaultValue === '' && <option value="">Escolha o cliente</option>}
        {options.map((option) => (
          <option key={option.ulid} value={option.ulid}>
            {option.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}
