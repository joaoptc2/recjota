'use client';

import { type ChangeEvent, useState } from 'react';
import { Alert } from '@/components/ui/display';
import {
  hexOfDigest,
  sameSha256,
  VERIFY_MESSAGES as V,
} from '@/shared/rules/commercial/contract-screens';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';

type Outcome =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'same' }
  | { kind: 'different' }
  | { kind: 'failed'; message: string };

/**
 * "Confira seu arquivo" (ESPEC-FASES-2-4, G.2.8; passo C11b): o SHA-256 do PDF escolhido é
 * calculado **no navegador** (`crypto.subtle.digest`) e comparado com o do contrato assinado. O
 * arquivo não sai do aparelho: nada é enviado ao servidor.
 */
export function FileHashCheck({
  number,
  signedPdfSha256,
}: {
  number: string;
  signedPdfSha256: string | null;
}) {
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });

  async function onChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file === undefined) {
      return;
    }
    if (typeof crypto === 'undefined' || crypto.subtle === undefined) {
      setOutcome({ kind: 'failed', message: V.checkUnsupported });
      return;
    }
    setOutcome({ kind: 'working' });
    try {
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      setOutcome(
        sameSha256(hexOfDigest(digest), signedPdfSha256) ? { kind: 'same' } : { kind: 'different' },
      );
    } catch {
      setOutcome({ kind: 'failed', message: V.checkFailed });
    }
  }

  return (
    <section
      aria-labelledby="conferir-titulo"
      className="card space-y-3 p-4"
      data-testid="verify-file"
    >
      <h2 id="conferir-titulo" className="text-base font-semibold">
        {V.checkTitle}
      </h2>
      <p className="text-sm text-slate-600 dark:text-slate-300">{V.checkIntro}</p>
      {signedPdfSha256 === null ? (
        <p className="text-sm text-slate-700 dark:text-slate-200">{V.checkNotSigned}</p>
      ) : (
        <div>
          <label htmlFor="verificar-arquivo" className="text-sm font-medium">
            {V.checkPick}
          </label>
          <input
            id="verificar-arquivo"
            type="file"
            accept="application/pdf,.pdf"
            onChange={onChange}
            className="mt-1 block w-full min-w-0 text-sm file:mr-3 file:min-h-11 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:text-sm file:font-medium dark:file:border-slate-600 dark:file:bg-slate-900"
            data-testid="verify-file-input"
          />
        </div>
      )}
      <div aria-live="polite">
        {outcome.kind === 'working' && <p className="text-sm">{V.checkWorking}</p>}
        {outcome.kind === 'same' && (
          <Alert type="success" live={false} data-testid="verify-file-same">
            {COMMERCIAL_MESSAGES.verify.identical(number)}
          </Alert>
        )}
        {outcome.kind === 'different' && (
          <Alert type="error" live={false} data-testid="verify-file-different">
            {COMMERCIAL_MESSAGES.verify.different}
          </Alert>
        )}
        {outcome.kind === 'failed' && (
          <Alert type="error" live={false}>
            {outcome.message}
          </Alert>
        )}
      </div>
    </section>
  );
}
