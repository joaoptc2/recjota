'use client';

import { Check, Copy } from 'lucide-react';
import { type ReactNode, useId, useRef, useState, useTransition } from 'react';
import { buttonClasses } from './button';
import { cn } from './cn';

/**
 * "Copiar" (ESPEC-FASES-2-4, A.10 e A.19): copia um texto para a área de transferência e diz o
 * resultado numa região viva ao lado ("Link copiado."). Generaliza o "Copiar" dos links de
 * aprovação (`issued-links.tsx`).
 *
 * O texto vem pronto (`text`) ou é buscado no clique (`resolveText`, uma Server Action já
 * embrulhada por quem chama com `callActionSafely`): o link da pessoa da galeria e a lista do
 * Lightroom não vão no HTML da página. No Safari a cópia depois de uma espera só funciona com
 * `ClipboardItem` recebendo a promessa (o gesto vale para a promessa); nos outros navegadores,
 * `writeText` depois de buscar. Sem permissão de área de transferência (ou sem a API), o texto
 * aparece num campo só leitura já selecionado, com o aviso para copiar pelo menu do aparelho.
 * A recusa do servidor (ou sem conexão) aparece no mesmo lugar, dizendo o que fazer.
 */

export interface CopyResolution {
  ok: boolean;
  /** O texto a copiar (no sucesso). */
  text?: string;
  /** No sucesso: o aviso depois de copiar (ex.: "27 nomes copiados…"); na recusa: o erro. */
  message?: string;
}

export interface CopyButtonProps {
  children: ReactNode;
  text?: string;
  resolveText?: () => Promise<CopyResolution>;
  /** Aviso depois de copiar (quando a resolução não traz o seu). */
  copiedMessage?: string;
  /** Rótulo do campo que aparece quando a cópia automática não deu. */
  fallbackLabel?: string;
  /**
   * Quando o texto já está à vista na tela (o código Pix na caixa, a linha digitável): a cópia
   * automática que não deu mostra só este aviso ("Toque e segure no código acima para copiar."),
   * sem repetir o texto num campo.
   */
  manualMessage?: string;
  className?: string;
  variant?: 'secondary' | 'primary' | 'ghost';
  /** Rótulo acessível completo ("Copiar link de Dra. Ana"). */
  'aria-label'?: string;
  testId?: string;
}

type Outcome =
  | { kind: 'copied'; message: string }
  | { kind: 'manual'; text: string }
  | { kind: 'error'; message: string };

async function writeWithPromise(text: Promise<string>): Promise<boolean> {
  const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  if (Item === undefined || navigator.clipboard?.write === undefined) {
    return false;
  }
  try {
    const blob = text.then((value) => new Blob([value], { type: 'text/plain' }));
    await navigator.clipboard.write([new Item({ 'text/plain': blob })]);
    return true;
  } catch {
    return false;
  }
}

async function writeText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText === undefined) {
      return false;
    }
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function CopyButton({
  children,
  text,
  resolveText,
  copiedMessage = 'Copiado.',
  fallbackLabel = 'Texto para copiar',
  manualMessage,
  className,
  variant = 'secondary',
  'aria-label': ariaLabel,
  testId,
}: CopyButtonProps) {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [pending, startTransition] = useTransition();
  const fieldId = useId();
  const field = useRef<HTMLInputElement>(null);

  function copy() {
    setOutcome(null);
    startTransition(async () => {
      if (text !== undefined) {
        setOutcome(
          (await writeText(text))
            ? { kind: 'copied', message: copiedMessage }
            : { kind: 'manual', text },
        );
        return;
      }
      if (resolveText === undefined) {
        return;
      }
      // A resolução é pedida uma vez e serve aos dois caminhos (ClipboardItem e writeText).
      const resolution = resolveText();
      const textPromise = resolution.then((result) => {
        if (!result.ok || result.text === undefined) {
          throw new Error('sem texto');
        }
        return result.text;
      });
      const viaItem = writeWithPromise(textPromise);
      const result = await resolution;
      if (!result.ok || result.text === undefined) {
        setOutcome({
          kind: 'error',
          message: result.message ?? 'Não deu para copiar agora. Tente de novo.',
        });
        return;
      }
      const copied = (await viaItem) || (await writeText(result.text));
      setOutcome(
        copied
          ? { kind: 'copied', message: result.message ?? copiedMessage }
          : { kind: 'manual', text: result.text },
      );
      if (!copied) {
        requestAnimationFrame(() => field.current?.select());
      }
    });
  }

  return (
    <div className="min-w-0">
      <button
        type="button"
        className={buttonClasses(variant, { className: cn('px-3 py-1.5 text-xs', className) })}
        onClick={copy}
        aria-busy={pending || undefined}
        aria-label={ariaLabel}
        data-testid={testId}
      >
        {outcome?.kind === 'copied' ? (
          <Check aria-hidden="true" size={14} />
        ) : (
          <Copy aria-hidden="true" size={14} />
        )}
        {pending ? 'Copiando…' : children}
      </button>
      <div aria-live="polite" className="min-w-0">
        {outcome?.kind === 'copied' && (
          <p className="mt-1 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">
            {outcome.message}
          </p>
        )}
        {outcome?.kind === 'error' && (
          <p className="mt-1 text-xs text-rose-700 [overflow-wrap:anywhere] dark:text-rose-400">
            {outcome.message}
          </p>
        )}
        {outcome?.kind === 'manual' && manualMessage !== undefined && (
          <p className="mt-1 text-xs text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
            {manualMessage}
          </p>
        )}
        {outcome?.kind === 'manual' && manualMessage === undefined && (
          <div className="mt-2 min-w-0">
            <label htmlFor={fieldId} className="block text-xs font-medium">
              {fallbackLabel}
            </label>
            <input
              ref={field}
              id={fieldId}
              readOnly
              value={outcome.text}
              onFocus={(event) => event.currentTarget.select()}
              className="input mt-1 w-full font-mono text-xs"
            />
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Não deu para copiar sozinho: selecione o texto e copie com o menu do aparelho.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
