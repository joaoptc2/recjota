'use client';

import { useEffect } from 'react';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { ErrorPanel } from '@/components/errors/error-panel';
import { buttonClasses } from '@/components/ui/button';

/**
 * 500 (TELAS-193): erro inesperado em qualquer página. O detalhe do servidor
 * não chega ao navegador em produção (só o `digest`, que liga ao log).
 */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const digest =
    error instanceof Error && 'digest' in error && typeof error.digest === 'string'
      ? error.digest
      : null;

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <>
      <title>{`${ERROR_CONTENT[500].title}`}</title>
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
    </>
  );
}
