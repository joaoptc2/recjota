'use client';

import { LogOut } from 'lucide-react';
import { useEffect, useState } from 'react';
import { sair } from '@/app/_actions/auth';
import { cn } from '@/components/ui/cn';
import { PUSH_SUBSCRIPTION_EVENT } from '@/shared/rules/push';

/**
 * Botão "Sair" (TELAS-004, AUTH-192): formulário com a Server Action que
 * apaga a sessão e volta para /entrar. `icon` = só o ícone com
 * `aria-label="Sair"` (cabeçalho do celular e do portal). Se este navegador
 * recebe os avisos (Web Push), o endereço da inscrição vai junto e o servidor
 * a apaga: quem sai de um aparelho compartilhado não continua recebendo ali
 * os avisos dos seus clientes (docs/ARQUITETURA.md, seção 23). O endereço é
 * lido ao montar e atualizado quando o botão "Avisos neste aparelho" ativa ou
 * desativa nesta mesma página (`PUSH_SUBSCRIPTION_EVENT`). Sem JavaScript o
 * formulário funciona do mesmo jeito (sai sem o endereço).
 */
export function LogoutButton({
  variant = 'full',
  className,
}: {
  variant?: 'full' | 'icon';
  className?: string;
}) {
  const [pushEndpoint, setPushEndpoint] = useState('');

  useEffect(() => {
    const onChange = (event: Event) => {
      const endpoint = (event as CustomEvent<string | null>).detail;
      setPushEndpoint(typeof endpoint === 'string' ? endpoint : '');
    };
    window.addEventListener(PUSH_SUBSCRIPTION_EVENT, onChange);
    return () => window.removeEventListener(PUSH_SUBSCRIPTION_EVENT, onChange);
  }, []);

  useEffect(() => {
    let active = true;
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    navigator.serviceWorker
      .getRegistration('/')
      .then((registration) => registration?.pushManager?.getSubscription() ?? null)
      .then((subscription) => {
        if (active && subscription) {
          setPushEndpoint(subscription.endpoint);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  return (
    <form action={sair}>
      <input type="hidden" name="pushEndpoint" value={pushEndpoint} />
      <button
        type="submit"
        aria-label={variant === 'icon' ? 'Sair' : undefined}
        title={variant === 'icon' ? 'Sair' : undefined}
        className={cn(
          'flex items-center gap-2 rounded-lg text-sm text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800',
          variant === 'icon' ? 'p-2' : 'px-3 py-2',
          className,
        )}
      >
        <LogOut aria-hidden="true" size={20} strokeWidth={1.7} />
        {variant === 'full' && 'Sair'}
      </button>
    </form>
  );
}
