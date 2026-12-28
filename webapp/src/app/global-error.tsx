'use client';

import { ERROR_CONTENT } from '@/components/errors/error-content';
import { ErrorPanel } from '@/components/errors/error-panel';
import { buttonClasses } from '@/components/ui/button';
import './globals.css';

/**
 * Erro fora do alcance do `error.tsx` (no próprio layout raiz ou no metadata
 * da página): substitui o documento inteiro, com outro `<html>`, sem o layout
 * raiz. Por isso fica no tema claro (o script de tema leva o nonce da CSP, que
 * um componente cliente não alcança) e a aba sai só com o título do erro, sem
 * a agência; `noindex, nofollow` vai aqui mesmo (ARQUITETURA §15).
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  // O mesmo "Detalhe" do error.tsx: o código do registro, que liga ao log.
  const digest =
    error instanceof Error && 'digest' in error && typeof error.digest === 'string'
      ? error.digest
      : null;
  return (
    <html lang="pt-BR">
      <body className="min-h-full font-sans">
        <title>{ERROR_CONTENT[500].title}</title>
        <meta name="robots" content="noindex, nofollow" />
        <ErrorPanel
          content={ERROR_CONTENT[500]}
          detail={digest === null ? null : `código do registro ${digest}`}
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
