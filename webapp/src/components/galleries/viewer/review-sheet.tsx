'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogRoot } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/display';
import { useImageFallback } from '@/components/ui/image-fallback';
import { GALLERY_MESSAGES } from '@/shared/galleries-view';
import { selectionSummaryText } from '@/shared/rules/galleries';

export interface ReviewThumb {
  ulid: string;
  number: number;
  filename: string;
  gridUrl: string | null;
}

/** Miniaturas que a revisão mostra; o resto vira "e mais N". */
const THUMBS_SHOWN = 60;

/**
 * Revisar e enviar (F.2.3, item 7): as miniaturas da escolha, "27 fotos: 25 incluídas + 2 extras ×
 * R$ 40,00 = R$ 80,00", os pedidos de ajuste da rodada, a caixa obrigatória do aceite das extras,
 * o aviso de que a escolha fica travada e **Voltar e ajustar** / **Enviar minha escolha**. A
 * recusa do servidor (a escolha mudou, o preço mudou, já enviada) aparece aqui dentro.
 */
export function ReviewSheet({
  open,
  onOpenChange,
  thumbs,
  included,
  allowExtras,
  extraPriceCents,
  comments,
  agencyName,
  pending,
  error,
  onSubmit,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  thumbs: readonly ReviewThumb[];
  included: number | null;
  allowExtras: boolean;
  extraPriceCents: number | null;
  comments: number;
  agencyName: string;
  pending: boolean;
  error: string | null;
  onSubmit: (acknowledgeExtras: boolean) => void;
  /** Para onde volta o foco ao fechar (o botão "Enviar minha escolha" que abriu a revisão). */
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const [acknowledged, setAcknowledged] = useState(false);
  const checkboxId = useId();
  const errorId = useId();
  const selected = thumbs.length;
  const extras = included === null ? 0 : Math.max(0, selected - included);
  const extraTotal = extras * (extraPriceCents ?? 0);
  const summary = selectionSummaryText({
    selected,
    included,
    allowExtras,
    priceCents: extraPriceCents,
  });
  const needsAck = extras > 0 && allowExtras;
  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        if (!next) setAcknowledged(false);
        onOpenChange(next);
      }}
    >
      <DialogContent
        title="Revise sua escolha"
        description={summary}
        className="sm:max-w-lg"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <div className="mt-4 space-y-4" data-testid="viewer-review">
          <ul className="grid grid-cols-4 gap-1.5 sm:grid-cols-6" aria-label="Fotos da escolha">
            {thumbs.slice(0, THUMBS_SHOWN).map((thumb) => (
              <li key={thumb.ulid}>
                <ReviewThumbImage thumb={thumb} />
              </li>
            ))}
          </ul>
          {thumbs.length > THUMBS_SHOWN && (
            <p className="text-xs text-slate-600 dark:text-slate-400">
              e mais {thumbs.length - THUMBS_SHOWN} fotos
            </p>
          )}
          {comments > 0 && (
            <p className="text-sm text-slate-700 dark:text-slate-300">
              {comments === 1 ? '1 pedido de ajuste' : `${comments} pedidos de ajuste`}
            </p>
          )}
          {needsAck && (
            <div className="flex items-start gap-3">
              <input
                id={checkboxId}
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                className="mt-0.5 size-5 shrink-0 accent-slate-950 dark:accent-slate-50"
                data-testid="viewer-review-extras"
              />
              <label htmlFor={checkboxId} className="text-sm">
                {GALLERY_MESSAGES.extrasAgreement(extras, extraTotal, agencyName)}
              </label>
            </div>
          )}
          <p className="text-sm text-slate-700 dark:text-slate-300">
            {GALLERY_MESSAGES.submitLockWarning(agencyName)}
          </p>
          {error !== null && (
            <Alert type="error" id={errorId} data-testid="viewer-review-error">
              {error}
            </Alert>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              className="min-h-11"
            >
              Voltar e ajustar
            </Button>
            <Button
              type="button"
              pending={pending}
              onClick={() => onSubmit(acknowledged)}
              aria-describedby={error !== null ? errorId : undefined}
              className="min-h-11"
              data-testid="viewer-review-submit"
            >
              Enviar minha escolha
            </Button>
          </div>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}

function ReviewThumbImage({ thumb }: { thumb: ReviewThumb }) {
  const { failed, imgRef, onError } = useImageFallback();
  return (
    <div
      className="relative aspect-square overflow-hidden rounded-md bg-slate-100 dark:bg-slate-800"
      title={`Foto ${thumb.number}, ${thumb.filename}`}
    >
      {thumb.gridUrl !== null && !failed ? (
        // biome-ignore lint/performance/noImgElement: prova com marca d'água servida pela rota da sessão (sem otimização do Next).
        <img
          ref={imgRef}
          src={thumb.gridUrl}
          alt={`Foto ${thumb.number}`}
          loading="lazy"
          draggable={false}
          onError={onError}
          className="size-full object-cover"
        />
      ) : (
        <span className="flex size-full items-center justify-center font-mono text-xs text-slate-700 dark:text-slate-200">
          {thumb.number}
        </span>
      )}
    </div>
  );
}
