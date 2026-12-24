'use client';

import { Check, Copy, MessageCircle } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { buttonClasses } from '@/components/ui/button';
import type { IssuedLink } from '@/shared/approvals-view';

/**
 * "Links de aprovação emitidos" (APROVACAO-125): por link, o nome (senão o
 * e-mail, senão "Link avulso"), o endereço num campo só leitura (o token em
 * claro só existe agora, logo depois de emitir), "Copiar" e "WhatsApp" com a
 * mensagem pronta (nova aba, `noopener`). O WhatsApp de cada link leva o
 * post certo (no Laravel saía o primeiro post da lista, APROVACAO-199) e a
 * seleção é por código registrado, não por handler inline, que o CSP com
 * nonce não roda (APROVACAO-339).
 */
export function IssuedLinks({ links }: { links: IssuedLink[] }) {
  // Pode haver mais de uma lista na tela (o envio e o "Reemitir" de uma linha): ids únicos.
  const idPrefix = useId();
  if (links.length === 0) {
    return null;
  }
  return (
    <div
      className="rounded-lg border border-slate-200 p-3 dark:border-slate-700"
      data-testid="issued-links"
    >
      <p className="text-sm font-semibold">Links de aprovação emitidos</p>
      <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
        Cada link é pessoal e deixa de valer se o post for editado.
      </p>
      <ul className="mt-3 space-y-3">
        {links.map((link, index) => (
          <IssuedLinkRow key={link.url} link={link} inputId={`${idPrefix}-${index}`} />
        ))}
      </ul>
    </div>
  );
}

function IssuedLinkRow({ link, inputId }: { link: IssuedLink; inputId: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<'copied' | 'selected' | null>(null);
  const label = link.recipientName ?? link.recipientEmail ?? 'Link avulso';

  async function copy() {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied('copied');
    } catch {
      // Sem permissão de área de transferência: deixa o endereço selecionado.
      inputRef.current?.select();
      setCopied('selected');
    }
  }

  return (
    <li className="min-w-0">
      <label htmlFor={inputId} className="block text-xs font-medium [overflow-wrap:anywhere]">
        {label}
      </label>
      <input
        ref={inputRef}
        id={inputId}
        readOnly
        value={link.url}
        aria-label={`Link de aprovação de ${label}`}
        onFocus={(event) => event.currentTarget.select()}
        className="input mt-1 w-full font-mono text-xs"
        data-testid="issued-link-url"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={buttonClasses('secondary', { className: 'px-3 py-1.5 text-xs' })}
          onClick={copy}
        >
          {copied === 'copied' ? (
            <Check aria-hidden="true" size={14} />
          ) : (
            <Copy aria-hidden="true" size={14} />
          )}
          Copiar
        </button>
        <a
          href={link.whatsAppUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClasses('secondary', { className: 'px-3 py-1.5 text-xs' })}
        >
          <MessageCircle aria-hidden="true" size={14} />
          WhatsApp
        </a>
        <span className="text-xs text-slate-600 dark:text-slate-400" aria-live="polite">
          {copied === 'copied' && 'Link copiado.'}
          {copied === 'selected' && 'Link selecionado: copie com o menu do aparelho.'}
        </span>
      </div>
    </li>
  );
}
