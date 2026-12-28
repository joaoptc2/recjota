'use client';

import { MessageSquarePlus, RotateCcw, RotateCw } from 'lucide-react';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import { Label, Select } from '@/components/ui/form';
import type { ReviewDelivery, ReviewMedia } from '@/shared/approvals-view';
import { formatTimecode, VIDEO_REVIEW_MESSAGES as M } from '@/shared/rules/video-review';

/**
 * Player da revisão de vídeo (ESPEC-FASE-5, frente V; V.5): o vídeo da entrega escolhida (o
 * original, com `Range`; `preload="metadata"`, sem autoplay), abas "Vídeo 1"/"Foto 2" no
 * carrossel, o seletor "Entrega: V3 (atual) / V2 / V1" e os botões "Voltar 5 s", "Avançar 5 s" e
 * "Comentar neste momento". O estado (entrega, mídia, pedido de comentário) vive no
 * `VideoReviewProvider`, para os botões de tempo da conversa (`TimecodeButton`) e o formulário
 * de comentário falarem com o mesmo player.
 *
 * Acessibilidade (V.5): `aria-label` "Vídeo 1 de 2"; o tempo atual visível; região viva só ao
 * pausar ou saltar; "Comentar neste momento" com o nome fixo e o tempo em `aria-describedby`;
 * depois do salto, o foco vai para o vídeo (pausado no ponto). Alvos de 44 px; o vídeo tem no
 * máximo 60% da altura da tela (celular primeiro).
 */

export interface CommentRequest {
  mediaKey: string;
  ms: number | null;
  nonce: number;
}

interface VideoReviewValue {
  deliveries: readonly ReviewDelivery[];
  delivery: ReviewDelivery | null;
  media: ReviewMedia | null;
  canComment: boolean;
  /** Tela do link: só a versão atual; comentário de outra V diz que aquele vídeo não está ali. */
  linkMode: boolean;
  /** A entrega em tela tem vídeo (o formulário mostra o campo de tempo). */
  hasVideo: boolean;
  selectDelivery: (key: string) => void;
  selectDeliveryNumber: (number: number) => boolean;
  selectMedia: (key: string) => void;
  /** A mídia está em alguma entrega do player (o botão de tempo só salta para o que existe). */
  findMedia: (key: string) => { delivery: ReviewDelivery; media: ReviewMedia } | null;
  /** Salta para o momento: troca de entrega e de mídia se preciso, pausa e foca o vídeo. */
  seek: (mediaKey: string, ms: number) => boolean;
  /** O vídeo e o segundo em tela (para "Usar o momento atual"). */
  currentMoment: () => { mediaKey: string; ms: number | null } | null;
  /** "Comentar neste momento": pausa e pede ao formulário o tempo e o foco. */
  requestComment: () => void;
  commentRequest: CommentRequest | null;
  // Internos do player
  videoRef: React.RefObject<HTMLVideoElement | null>;
  pendingSeek: React.RefObject<number | null>;
  announce: (text: string) => void;
  announcement: string;
}

const VideoReviewContext = createContext<VideoReviewValue | null>(null);

/** O player em volta (ou `null` fora dele: a tela sem vídeo mostra o tempo como texto). */
export function useVideoReview(): VideoReviewValue | null {
  return useContext(VideoReviewContext);
}

export function VideoReviewProvider({
  deliveries,
  canComment = false,
  linkMode = false,
  children,
}: {
  deliveries: readonly ReviewDelivery[];
  canComment?: boolean;
  linkMode?: boolean;
  children: ReactNode;
}) {
  const [deliveryKey, setDeliveryKey] = useState<string | null>(deliveries[0]?.key ?? null);
  const delivery = deliveries.find((item) => item.key === deliveryKey) ?? deliveries[0] ?? null;
  const [mediaKey, setMediaKey] = useState<string | null>(delivery?.media[0]?.key ?? null);
  const media = delivery?.media.find((item) => item.key === mediaKey) ?? delivery?.media[0] ?? null;
  const [commentRequest, setCommentRequest] = useState<CommentRequest | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pendingSeek = useRef<number | null>(null);

  const findMedia = useCallback(
    (key: string) => {
      const ordered = delivery === null ? deliveries : [delivery, ...deliveries];
      for (const item of ordered) {
        const found = item.media.find((candidate) => candidate.key === key);
        if (found !== undefined) {
          return { delivery: item, media: found };
        }
      }
      return null;
    },
    [deliveries, delivery],
  );

  const announce = useCallback((text: string) => {
    // Texto igual não seria lido de novo: troca por um espaço antes.
    setAnnouncement((previous) => (previous === text ? `${text}\u00a0` : text));
  }, []);

  const seek = useCallback(
    (key: string, ms: number) => {
      const found = findMedia(key);
      if (found === null || found.media.kind !== 'video') {
        return false;
      }
      const sameVideo = found.media.key === media?.key && found.delivery.key === delivery?.key;
      setDeliveryKey(found.delivery.key);
      setMediaKey(found.media.key);
      const video = videoRef.current;
      if (sameVideo && video !== null && video.readyState >= 1) {
        applySeek(video, ms);
      } else {
        // O vídeo novo aplica o salto quando carregar os metadados.
        pendingSeek.current = ms;
      }
      announce(`${found.media.label} em ${formatTimecode(ms)}`);
      return true;
    },
    [announce, delivery?.key, findMedia, media?.key],
  );

  const currentMoment = useCallback(() => {
    if (media === null) {
      return null;
    }
    if (media.kind !== 'video') {
      return { mediaKey: media.key, ms: null };
    }
    const video = videoRef.current;
    return {
      mediaKey: media.key,
      ms: video === null ? 0 : Math.max(0, Math.floor(video.currentTime) * 1000),
    };
  }, [media]);

  const value = useMemo<VideoReviewValue>(
    () => ({
      deliveries,
      delivery,
      media,
      canComment,
      linkMode,
      hasVideo: delivery?.media.some((item) => item.kind === 'video') ?? false,
      selectDelivery: (key) => {
        setDeliveryKey(key);
        const next = deliveries.find((item) => item.key === key);
        setMediaKey(next?.media[0]?.key ?? null);
      },
      selectDeliveryNumber: (number) => {
        const next = deliveries.find((item) => item.number === number);
        if (next === undefined) {
          return false;
        }
        setDeliveryKey(next.key);
        setMediaKey(next.media[0]?.key ?? null);
        return true;
      },
      selectMedia: setMediaKey,
      findMedia,
      seek,
      currentMoment,
      requestComment: () => {
        videoRef.current?.pause();
        const moment = currentMoment();
        if (moment !== null) {
          setCommentRequest((previous) => ({
            mediaKey: moment.mediaKey,
            ms: moment.ms,
            nonce: (previous?.nonce ?? 0) + 1,
          }));
        }
      },
      commentRequest,
      videoRef,
      pendingSeek,
      announce,
      announcement,
    }),
    [
      announce,
      announcement,
      canComment,
      commentRequest,
      currentMoment,
      deliveries,
      delivery,
      findMedia,
      linkMode,
      media,
      seek,
    ],
  );
  return <VideoReviewContext.Provider value={value}>{children}</VideoReviewContext.Provider>;
}

function applySeek(video: HTMLVideoElement, ms: number) {
  video.pause();
  const seconds = ms / 1000;
  video.currentTime = Number.isFinite(video.duration)
    ? Math.min(seconds, Math.max(0, video.duration - 0.05))
    : seconds;
  video.focus({ preventScroll: false });
}

/** O player (entrega, abas, vídeo ou foto, botões). Precisa do `VideoReviewProvider` em volta. */
export function VideoReviewPlayer({ className = '' }: { className?: string }) {
  const review = useVideoReview();
  const selectId = `${useId()}-entrega`;
  if (review === null || review.delivery === null) {
    return null;
  }
  const { deliveries, delivery, media } = review;
  const items = delivery.media;
  return (
    <div className={`min-w-0 ${className}`} data-testid="video-review-player">
      {deliveries.length > 1 && (
        <div className="mb-3 flex min-w-0 flex-wrap items-center gap-2">
          <Label htmlFor={selectId} className="mb-0">
            {M.deliveryLabel}
          </Label>
          <Select
            id={selectId}
            className="min-h-11 w-auto max-w-full"
            value={delivery.key}
            onChange={(event) => review.selectDelivery(event.currentTarget.value)}
          >
            {deliveries.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </Select>
        </div>
      )}
      {items.length > 1 && (
        // biome-ignore lint/a11y/useSemanticElements: grupo de botões de alternância
        <div role="group" aria-label="Mídias do post" className="mb-3 flex flex-wrap gap-2">
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={item.key === media?.key}
              onClick={() => review.selectMedia(item.key)}
              className={`min-h-11 rounded-lg border px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 ${
                item.key === media?.key
                  ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-900'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      {media === null ? (
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Esta entrega não tem mídia para mostrar.
        </p>
      ) : media.kind === 'video' ? (
        <VideoItem
          key={`${delivery.key}:${media.key}`}
          media={media}
          position={items.indexOf(media) + 1}
          total={items.length}
        />
      ) : (
        <ImageItem media={media} />
      )}
      <p aria-live="polite" className="sr-only">
        {review.announcement}
      </p>
    </div>
  );
}

function ImageItem({ media }: { media: ReviewMedia }) {
  return media.posterUrl !== null ? (
    // biome-ignore lint/performance/noImgElement: prévia autenticada ou assinada (rota própria)
    <img
      src={media.posterUrl}
      alt={media.alt}
      className="mx-auto max-h-[60dvh] w-auto max-w-full rounded-lg object-contain"
    />
  ) : (
    <p className="rounded-lg bg-slate-100 p-6 text-center text-sm text-slate-700 dark:bg-slate-800 dark:text-slate-300">
      {media.processing ? 'Processando…' : 'Sem prévia'}
    </p>
  );
}

function VideoItem({
  media,
  position,
  total,
}: {
  media: ReviewMedia;
  position: number;
  total: number;
}) {
  const review = useVideoReview();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const timeId = `${useId()}-tempo`;

  if (review === null) {
    return null;
  }
  const { videoRef, pendingSeek, announce } = review;

  if (media.videoUrl === null) {
    return (
      <div className="rounded-lg bg-slate-100 p-4 text-sm text-slate-700 dark:bg-slate-800 dark:text-slate-200">
        {media.posterUrl !== null && (
          // biome-ignore lint/performance/noImgElement: pôster autenticado ou assinado
          <img
            src={media.posterUrl}
            alt={media.alt}
            className="mx-auto mb-3 max-h-[40dvh] w-auto max-w-full rounded object-contain"
          />
        )}
        <p>{M.videoProcessing}</p>
      </div>
    );
  }

  const label = total > 1 ? `Vídeo ${position} de ${total}` : media.label;
  const nowLabel = formatTimecode(seconds * 1000);
  return (
    <div className="min-w-0">
      <div className="overflow-hidden rounded-lg bg-black">
        {/* biome-ignore lint/a11y/useMediaCaption: vídeo de aprovação sem legenda própria (o MANUAL orienta) */}
        <video
          key={attempt}
          ref={(element) => {
            videoRef.current = element;
          }}
          src={media.videoUrl}
          poster={media.posterUrl ?? undefined}
          controls
          playsInline
          preload="metadata"
          aria-label={label}
          className="mx-auto block max-h-[60dvh] w-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
          onLoadedMetadata={(event) => {
            const pending = pendingSeek.current;
            if (pending !== null) {
              pendingSeek.current = null;
              applySeek(event.currentTarget, pending);
            }
          }}
          onTimeUpdate={(event) => {
            const next = Math.floor(event.currentTarget.currentTime);
            setSeconds((previous) => (previous === next ? previous : next));
          }}
          onSeeked={(event) => {
            setSeconds(Math.floor(event.currentTarget.currentTime));
          }}
          onPause={(event) => {
            const at = Math.floor(event.currentTarget.currentTime) * 1000;
            announce(`${media.label} pausado em ${formatTimecode(at)}`);
          }}
          onError={() => setFailed(true)}
        />
      </div>
      {failed && (
        <div className="mt-3">
          <Alert type="error" live={false}>
            {M.videoFailed}
          </Alert>
          <Button
            variant="secondary"
            className="mt-2 min-h-11"
            onClick={() => {
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            {M.retryVideo}
          </Button>
        </div>
      )}
      <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2">
        <p id={timeId} className="mr-auto text-sm tabular-nums text-slate-700 dark:text-slate-200">
          {media.label} · {nowLabel}
          {media.durationMs !== null && ` de ${formatTimecode(media.durationMs)}`}
        </p>
        <Button
          variant="ghost"
          className="min-h-11 px-3 text-sm"
          onClick={() => nudge(videoRef.current, -5)}
        >
          <RotateCcw aria-hidden="true" size={16} />
          {M.back5}
        </Button>
        <Button
          variant="ghost"
          className="min-h-11 px-3 text-sm"
          onClick={() => nudge(videoRef.current, 5)}
        >
          <RotateCw aria-hidden="true" size={16} />
          {M.forward5}
        </Button>
        {review.canComment && (
          <Button
            variant="secondary"
            className="min-h-11 px-3 text-sm"
            aria-describedby={timeId}
            onClick={() => review.requestComment()}
          >
            <MessageSquarePlus aria-hidden="true" size={16} />
            {M.commentAtMoment}
          </Button>
        )}
      </div>
    </div>
  );
}

function nudge(video: HTMLVideoElement | null, deltaSeconds: number) {
  if (video === null) {
    return;
  }
  const max = Number.isFinite(video.duration) ? video.duration : Number.POSITIVE_INFINITY;
  video.currentTime = Math.min(max, Math.max(0, video.currentTime + deltaSeconds));
}
