import type { ReactNode } from 'react';
import { buttonClasses } from '@/components/ui/button';
import { type ErrorContent, errorDetail } from './error-content';

/**
 * Molde comum das páginas de erro (TELAS-188): cartão `role="alert"` com
 * "Erro {código}", título, o que aconteceu, "O que fazer" e um botão.
 * Coluna de até 720 px, sem menu, como o layout `bare` do Laravel.
 */
export function ErrorPanel({
  content,
  detail,
  action,
}: {
  content: ErrorContent;
  detail?: string | null;
  /** Botão próprio (ex.: "Tentar de novo" que chama `retry()`); padrão: link para "/". */
  action?: ReactNode;
}) {
  const shownDetail = errorDetail(detail);
  return (
    <div className="min-h-dvh px-4 pt-6 pb-16">
      <main id="conteudo" className="mx-auto max-w-[720px]">
        <div role="alert" className="card p-5" data-testid="error-page">
          <p className="text-xs text-slate-500 dark:text-slate-400">Erro {content.code}</p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">{content.title}</h1>
          <p className="mt-1 text-slate-500 dark:text-slate-400">{content.happened}</p>
          <h2 className="mt-6 text-base font-semibold">O que fazer</h2>
          <p className="mt-2">{content.whatToDo}</p>
          <div className="mt-5 flex flex-wrap gap-2">
            {action ?? (
              // Link comum (não <Link>): sai do estado de erro com carga completa.
              <a href="/" className={buttonClasses('primary')}>
                {content.actionLabel}
              </a>
            )}
          </div>
          {shownDetail !== null && (
            <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
              Detalhe: {shownDetail}
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
