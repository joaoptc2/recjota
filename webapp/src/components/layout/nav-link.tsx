'use client';

import { LoaderCircle } from 'lucide-react';
import NextLink, { useLinkStatus } from 'next/link';
import { type ComponentProps, type ReactNode, useEffect, useState } from 'react';
import { Icon, type IconName } from '@/components/ui/icons';

/**
 * Item de navegação (menu do painel, gaveta do celular, barras inferiores e menu do portal) com
 * **estado de espera** (ARQUITETURA §15, "Espera na navegação"): as áreas logadas não têm
 * `loading.tsx` (com ele o 403/404 sairia com status 200), e a tela nova só aparece quando o
 * servidor termina de montá-la. Sem nada no lugar, o toque num item com o servidor lento não
 * mudava nada — a tela antiga ficava, o item ativo continuava o antigo — e a pessoa tocava de
 * novo ou achava que o app tinha travado. Enquanto a navegação deste link está pendente
 * (`useLinkStatus`), o item fica com `aria-busy="true"` e o ícone vira um indicador girando, no
 * mesmo lugar e do mesmo tamanho (sem mexer no resto do item); o foco continua no item tocado.
 * Não interfere no 403/404: a página continua decidindo o status antes de enviar.
 */

/** Avisa o item quando a navegação dele está pendente (`useLinkStatus` só vale dentro do link). */
function PendingReporter({ onChange }: { onChange: (pending: boolean) => void }) {
  const { pending } = useLinkStatus();
  useEffect(() => {
    onChange(pending);
  }, [pending, onChange]);
  return null;
}

export interface NavLinkProps
  extends Omit<ComponentProps<typeof NextLink>, 'children' | 'aria-busy'> {
  icon: IconName;
  iconClassName?: string;
  children: ReactNode;
  /** Chamado quando a espera começa (`true`) e termina (`false`). */
  onPendingChange?: (pending: boolean) => void;
}

export function NavLink({
  icon,
  iconClassName,
  children,
  onPendingChange,
  ...props
}: NavLinkProps) {
  const [pending, setPending] = useState(false);
  useEffect(() => {
    onPendingChange?.(pending);
  }, [pending, onPendingChange]);
  return (
    <NextLink
      {...props}
      aria-busy={pending || undefined}
      data-pending={pending ? 'true' : undefined}
    >
      {pending ? (
        <LoaderCircle
          aria-hidden="true"
          size={20}
          strokeWidth={1.7}
          className={`shrink-0 animate-spin motion-reduce:animate-none ${iconClassName ?? ''}`}
          data-testid="nav-pending"
        />
      ) : (
        <Icon name={icon} className={iconClassName} />
      )}
      {children}
      <PendingReporter onChange={setPending} />
    </NextLink>
  );
}
