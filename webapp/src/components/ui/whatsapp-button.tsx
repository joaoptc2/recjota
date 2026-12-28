'use client';

import { MessageCircle } from 'lucide-react';
import { type ReactNode, useState, useTransition } from 'react';
import { buttonClasses } from './button';
import { cn } from './cn';

/**
 * "Enviar pelo WhatsApp" (ESPEC-FASES-2-4, A.10 e A.19): abre o `wa.me` com a mensagem pronta
 * numa aba nova (`noopener`). Generaliza o "WhatsApp" dos links de aprovação.
 *
 * - Com `href` (o endereço pronto), é um link comum: funciona sem JavaScript.
 * - Com `resolveHref` (uma Server Action embrulhada em `callActionSafely` por quem chama), o
 *   endereço é buscado no clique: o link pessoal da galeria não vai no HTML da página. A aba é
 *   aberta já no clique (o navegador só deixa abrir janela no gesto) e recebe o endereço quando
 *   ele chega, sem `opener` (a página do WhatsApp não alcança esta). Com a janela bloqueada, o
 *   endereço aparece como link para tocar; a recusa (ou sem conexão) aparece ao lado, dizendo o
 *   que fazer, e a aba vazia fecha.
 */

export interface WhatsAppResolution {
  ok: boolean;
  href?: string;
  message?: string;
}

export interface WhatsAppButtonProps {
  children?: ReactNode;
  href?: string;
  resolveHref?: () => Promise<WhatsAppResolution>;
  className?: string;
  variant?: 'secondary' | 'primary';
  'aria-label'?: string;
  testId?: string;
}

const LABEL = 'Enviar pelo WhatsApp';

export function WhatsAppButton({
  children = LABEL,
  href,
  resolveHref,
  className,
  variant = 'secondary',
  'aria-label': ariaLabel,
  testId,
}: WhatsAppButtonProps) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [blockedHref, setBlockedHref] = useState<string | null>(null);
  const classes = buttonClasses(variant, { className: cn('px-3 py-1.5 text-xs', className) });

  if (href !== undefined) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={classes}
        aria-label={ariaLabel}
        data-testid={testId}
      >
        <MessageCircle aria-hidden="true" size={14} />
        {children}
      </a>
    );
  }

  function open() {
    if (resolveHref === undefined) {
      return;
    }
    setError(null);
    setBlockedHref(null);
    // A aba vazia sai no gesto; o endereço chega depois.
    const popup = window.open('', '_blank');
    startTransition(async () => {
      const result = await resolveHref();
      if (!result.ok || result.href === undefined) {
        popup?.close();
        setError(result.message ?? 'Não deu para montar a mensagem agora. Tente de novo.');
        return;
      }
      if (popup === null) {
        setBlockedHref(result.href);
        return;
      }
      popup.opener = null;
      popup.location.href = result.href;
    });
  }

  return (
    <div className="min-w-0">
      <button
        type="button"
        className={classes}
        onClick={open}
        aria-busy={pending || undefined}
        aria-label={ariaLabel}
        data-testid={testId}
      >
        <MessageCircle aria-hidden="true" size={14} />
        {pending ? 'Abrindo…' : children}
      </button>
      <div aria-live="polite" className="min-w-0">
        {error !== null && (
          <p className="mt-1 text-xs text-rose-700 [overflow-wrap:anywhere] dark:text-rose-400">
            {error}
          </p>
        )}
        {blockedHref !== null && (
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            O navegador bloqueou a janela.{' '}
            <a
              href={blockedHref}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-brand-700 underline dark:text-brand-300"
            >
              Abrir o WhatsApp
            </a>
          </p>
        )}
      </div>
    </div>
  );
}
