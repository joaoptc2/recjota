'use client';

import { Badge } from '@/components/ui/display';
import type { ReviewCommentFields } from '@/shared/approvals-view';
import { VIDEO_REVIEW_MESSAGES as M } from '@/shared/rules/video-review';
import { useVideoReview } from './video-review-player';

const DONE_BADGE =
  'bg-emerald-50 text-emerald-800 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30';

const LINK_BUTTON =
  'inline-flex min-h-11 items-center rounded px-1 font-medium text-slate-900 underline underline-offset-2 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:text-white dark:hover:text-slate-200';

/**
 * "[0:12]" da conversa (V.5): com o player em volta e a mídia numa entrega dele, um botão "Ir
 * para 0:12 do vídeo 1" que salta, pausa e foca o vídeo (trocando de entrega se o comentário é de
 * outra V); fora disso, o tempo como texto.
 */
export function TimecodeButton({
  mediaKey,
  timecodeMs,
  timecodeLabel,
  mediaLabel,
}: {
  mediaKey: string | null;
  timecodeMs: number;
  timecodeLabel: string;
  mediaLabel: string | null;
}) {
  const review = useVideoReview();
  const found = review !== null && mediaKey !== null ? review.findMedia(mediaKey) : null;
  if (review === null || mediaKey === null || found === null || found.media.kind !== 'video') {
    return <span className="tabular-nums">{timecodeLabel}</span>;
  }
  const target = (mediaLabel ?? found.media.label).toLowerCase();
  return (
    <button
      type="button"
      className={`${LINK_BUTTON} tabular-nums`}
      aria-label={`Ir para ${timecodeLabel} do ${target}`}
      onClick={() => review.seek(mediaKey, timecodeMs)}
    >
      {timecodeLabel}
    </button>
  );
}

/**
 * Linha da revisão em cada comentário: "V2 · Vídeo 1 · [0:12]", o selo "Feito", "vídeo removido
 * do post" e, no comentário de uma V anterior que o player tem, "Ver vídeo da V1" (no link, que só
 * tem a versão atual, o aviso de que aquele vídeo não está ali).
 */
export function ReviewCommentMeta({ comment }: { comment: ReviewCommentFields }) {
  const review = useVideoReview();
  const parts: string[] = [];
  if (comment.deliveryLabel !== null) {
    parts.push(comment.deliveryLabel);
  }
  if (comment.mediaRemoved) {
    parts.push(M.videoRemoved);
  } else if (comment.mediaLabel !== null) {
    parts.push(comment.mediaLabel);
  }
  const hasTime = comment.timecodeMs !== null && comment.timecodeLabel !== null;
  if (parts.length === 0 && !hasTime && !comment.done) {
    return null;
  }
  const inPlayer =
    review !== null &&
    comment.deliveryNumber !== null &&
    review.deliveries.some((delivery) => delivery.number === comment.deliveryNumber);
  const otherDelivery =
    review !== null &&
    comment.deliveryNumber !== null &&
    review.delivery !== null &&
    review.delivery.number !== comment.deliveryNumber;
  return (
    <div
      className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-slate-600 dark:text-slate-300"
      data-testid="comment-review-meta"
    >
      {parts.length > 0 && <span className="[overflow-wrap:anywhere]">{parts.join(' · ')}</span>}
      {hasTime && (
        <>
          {parts.length > 0 && <span aria-hidden="true">·</span>}
          <TimecodeButton
            mediaKey={comment.mediaKey}
            timecodeMs={comment.timecodeMs ?? 0}
            timecodeLabel={comment.timecodeLabel ?? ''}
            mediaLabel={comment.mediaLabel}
          />
        </>
      )}
      {comment.done && <Badge classes={DONE_BADGE}>{M.doneBadge}</Badge>}
      {otherDelivery && inPlayer && comment.deliveryLabel !== null && !hasTime && (
        <button
          type="button"
          className={LINK_BUTTON}
          onClick={() => review?.selectDeliveryNumber(comment.deliveryNumber ?? 0)}
        >
          {M.seeVideoOf(comment.deliveryLabel)}
        </button>
      )}
      {review?.linkMode === true &&
        !inPlayer &&
        comment.deliveryLabel !== null &&
        comment.mediaKey !== null &&
        !comment.mediaRemoved &&
        review.findMedia(comment.mediaKey) === null && (
          <span className="basis-full">{M.videoNotInLink(comment.deliveryLabel)}</span>
        )}
    </div>
  );
}
