'use client';

import { useEffect } from 'react';
import { errorTabTitle, useAgencyName } from '@/components/errors/agency-name';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { ErrorPanel } from '@/components/errors/error-panel';
import { buttonClasses } from '@/components/ui/button';

/**
 * 500 (TELAS-193): erro inesperado em qualquer página. O detalhe do servidor
 * não chega ao navegador em produção (só o `digest`, que liga ao log). A mais
 * que o Laravel, "Tentar de novo" (o `retry()` do Next) antes de "Voltar ao
 * início" (ARQUITETURA §15). Aba "{erro} — {agência}", como o 403 e o 404: o
 * nome vem do layout raiz (`AgencyNameProvider`), porque componente cliente
 * não declara metadata.
 */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const digest =
    error instanceof Error && 'digest' in error && typeof error.digest === 'string'
      ? error.digest
      : null;

  const agency = useAgencyName();

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <>
      <title>{errorTabTitle(ERROR_CONTENT[500].title, agency)}</title>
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
