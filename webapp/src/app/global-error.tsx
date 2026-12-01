'use client';

import { ERROR_CONTENT } from '@/components/errors/error-content';
import { ErrorPanel } from '@/components/errors/error-panel';
import { buttonClasses } from '@/components/ui/button';
import './globals.css';

/**
 * Erro no próprio layout raiz (ex.: banco fora do ar ao montar a casca):
 * substitui o documento inteiro. Segue o tema do sistema operacional.
 */
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="pt-BR">
      <body className="min-h-full font-sans">
        <title>{ERROR_CONTENT[500].title}</title>
        <ErrorPanel
          content={ERROR_CONTENT[500]}
          action={
            <>
              <button type="button" onClick={() => retry()} className={buttonClasses('primary')}>
                Tentar de novo
              </button>
              <a href="/" className={buttonClasses('secondary')}>
                {ERROR_CONTENT[500].actionLabel}
              </a>
            </>
          }
        />
      </body>
    </html>
  );
}
