'use client';

import { useState, useTransition } from 'react';
import { protegerComPin, verPin } from '@/app/_actions/galleries';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { CopyButton } from '@/components/ui/copy-button';
import { formatGalleryPin } from '@/shared/rules/galleries';

/**
 * PIN da galeria (F.2.1-D, Configurações › Acesso): **Proteger com PIN** gera 6 números e mostra
 * "PIN da galeria: 482 913. Mande numa mensagem separada do link." com **Copiar PIN**; depois,
 * **Ver PIN** (auditado, sem o valor no registro), **Gerar outro PIN** e **Desligar PIN** (que a
 * galeria com fotos de paciente recusa). O PIN só aparece nesta tela, para quem pediu; nunca vai
 * no HTML da página nem no aviso do topo.
 */
export function PinControls({
  galleryUlid,
  hasPin,
  required,
  canShare,
}: {
  galleryUlid: string;
  hasPin: boolean;
  /** Fotos de paciente: o PIN é obrigatório (não aparece "Desligar PIN"). */
  required: boolean;
  canShare: boolean;
}) {
  const show = usePageFeedback();
  const [pin, setPin] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function pinOf(result: Awaited<ReturnType<typeof verPin>> | { ok: false; message: string }) {
    return result.ok && 'data' in result ? (result.data?.pin ?? null) : null;
  }

  async function change(enabled: boolean) {
    const result = await callActionSafely(() => protegerComPin(galleryUlid, enabled));
    const next = pinOf(result);
    setPin(next);
    show(
      next === null
        ? result
        : { ok: true, message: 'PIN novo gerado. Ele aparece abaixo, só para você.' },
    );
  }

  if (!canShare) {
    return (
      <p className="text-sm text-slate-600 dark:text-slate-300">
        {hasPin ? 'A galeria tem PIN.' : 'A galeria não tem PIN.'} Peça a um gestor para mudar o
        PIN.
      </p>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="gallery-pin">
      <p className="text-sm text-slate-700 dark:text-slate-200">
        {hasPin
          ? 'A galeria tem PIN: quem abre o link digita os 6 números antes de ver as fotos.'
          : 'Sem PIN: quem tem o link entra direto.'}
        {required && ' Galeria com fotos de paciente sempre tem PIN.'}
      </p>
      {pin !== null && (
        <div
          className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/60"
          role="status"
        >
          <p className="text-sm">
            PIN da galeria:{' '}
            <span className="font-mono text-lg font-semibold tracking-wider">
              {formatGalleryPin(pin)}
            </span>
            . Mande numa mensagem separada do link.
          </p>
          <div className="mt-2">
            <CopyButton text={pin} copiedMessage="PIN copiado." aria-label="Copiar PIN">
              Copiar PIN
            </CopyButton>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {!hasPin ? (
          <Button
            variant="primary"
            pending={pending}
            pendingLabel="Gerando…"
            onClick={() => startTransition(() => change(true))}
          >
            Proteger com PIN
          </Button>
        ) : (
          <>
            <Button
              variant="secondary"
              pending={pending}
              pendingLabel="Buscando…"
              onClick={() =>
                startTransition(async () => {
                  const result = await callActionSafely(() => verPin(galleryUlid));
                  const next = pinOf(result);
                  setPin(next);
                  if (next === null) {
                    show(result);
                  }
                })
              }
            >
              Ver PIN
            </Button>
            <ConfirmButton
              title="Gerar outro PIN?"
              description="O PIN atual deixa de valer: quem já entrou com ele vai precisar do PIN novo. Mande o PIN novo para cada pessoa."
              confirmLabel="Gerar outro PIN"
              confirmVariant="primary"
              cancelLabel="Voltar"
              pendingLabel="Gerando…"
              onConfirm={() => change(true)}
            >
              Gerar outro PIN
            </ConfirmButton>
            {!required && (
              <ConfirmButton
                title="Desligar o PIN?"
                description="Quem tem o link passa a entrar sem digitar números."
                confirmLabel="Desligar PIN"
                cancelLabel="Voltar"
                pendingLabel="Desligando…"
                onConfirm={() => change(false)}
              >
                Desligar PIN
              </ConfirmButton>
            )}
          </>
        )}
      </div>
    </div>
  );
}
