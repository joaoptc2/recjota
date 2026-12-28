'use client';

import { ImageOff, Play } from 'lucide-react';
import { useActionState, useCallback, useEffect, useRef, useState } from 'react';
import type { MagicLinkDecisionState } from '@/app/_actions/approvals';
import { generalError } from '@/components/auth/form-state';
import { Alert, EmptyState } from '@/components/ui/display';
import { useImageFallback } from '@/components/ui/image-fallback';
import { SubmitButton } from '@/components/ui/submit-button';
import { VideoReviewPlayer, VideoReviewProvider } from '@/components/video/video-review-player';
import type {
  MagicLinkBatchItem,
  MagicLinkDecisionData,
  MagicLinkMedia,
} from '@/shared/approvals-view';
import { ApprovalLinkAccess } from '@/shared/enums/approval-link-access';
import { ApprovalStatus } from '@/shared/enums/approval-status';
import { APPROVAL_ROLE_MESSAGES as R } from '@/shared/rules/approval-roles';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import { hasPlayableVideo } from '@/shared/rules/video-review';
import { APPROVAL_FORM_FIELDS as F } from '@/shared/schemas/approvals';
import { ConnectionBoundary } from './connection-boundary';
import {
  type LinkCommentAction,
  LinkCommentForm,
  linkReviewDeliveries,
  RoundsNote,
} from './magic-link-post';

/**
 * Tela do lote (`approval/lote.blade.php`, APROVACAO-118, APROVACAO-119,
 * APROVACAO-312, TELAS-186): os posts aguardando o cliente, cada um com
 * "Aprovar este" (o lote só aprova; ajustes e reprovação são pelo link do
 * post). Depois de aprovar, o post sai da lista e a contagem "{n}
 * aguardando você", abaixo do título, conta de novo, sem reler a página
 * (cada leitura conta um uso do link); o foco vai para a mensagem de sucesso
 * (o cartão com o botão clicado some). A contagem fica só aqui: o cabeçalho
 * da casca diz "Aprovação de conteúdo" (repetida lá, ficava com o número da
 * abertura enquanto esta mudava).
 */

type DecisionAction = (
  previous: MagicLinkDecisionState,
  formData: FormData,
) => Promise<NonNullable<MagicLinkDecisionState>>;

export function MagicLinkBatchScreen({
  posts,
  action,
  commentAction,
  access = ApprovalLinkAccess.Decide,
  canComment = false,
  needsName = false,
}: {
  posts: MagicLinkBatchItem[];
  action: DecisionAction;
  /** "Comentar" pelo link (trilha V), ligado ao token. */
  commentAction?: LinkCommentAction;
  /** O acesso do link (ESPEC-FASE-5, A-D6): só `decide` mostra "Aprovar este". */
  access?: ApprovalLinkAccess;
  /** O link comenta (`decide` ou `comment`; V-D12). */
  canComment?: boolean;
  needsName?: boolean;
}) {
  const decides = access === ApprovalLinkAccess.Decide;
  const [items, setItems] = useState(posts);
  const [message, setMessage] = useState<string | null>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const [focusTick, setFocusTick] = useState(0);

  const onApproved = useCallback((data: MagicLinkDecisionData, text: string | undefined) => {
    setItems((current) => current.filter((item) => item.postUlid !== data.postUlid));
    setMessage(text ?? null);
    setFocusTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    if (focusTick > 0) {
      feedbackRef.current?.focus();
    }
  }, [focusTick]);

  return (
    <>
      <div ref={feedbackRef} tabIndex={-1} className="outline-none" data-testid="decision-feedback">
        {message !== null && (
          <Alert type="success" className="mb-4" data-testid="decision-success">
            {message}
          </Alert>
        )}
      </div>
      <h1 className="text-lg font-semibold">
        {decides ? 'Aprovações pendentes' : 'Posts aguardando o cliente'}
      </h1>
      {!decides && (
        <Alert type="info" className="mt-2" data-testid="link-access-banner">
          {access === ApprovalLinkAccess.Comment ? R.linkReviewBanner : R.linkViewBanner}
        </Alert>
      )}
      <p className="mb-4 text-sm text-slate-600 dark:text-slate-300" data-testid="batch-count">
        {decides ? `${items.length} aguardando você` : `${items.length} aguardando decisão`}
      </p>
      {items.length === 0 ? (
        <div className="card">
          <EmptyState title="Nada pendente">
            Você está em dia. Quando a equipe enviar algo novo, você recebe um e-mail.
          </EmptyState>
        </div>
      ) : (
        <ul className="space-y-4">
          {items.map((item) => (
            <li key={item.postUlid} className="card overflow-hidden" data-testid="batch-post">
              {item.cover !== null && (
                <div className="relative aspect-square bg-slate-100 dark:bg-slate-800">
                  <Cover cover={item.cover} />
                  {item.mediaCount > 1 && (
                    <span className="absolute right-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-xs text-white">
                      {item.mediaCount} itens
                    </span>
                  )}
                </div>
              )}
              <div className="p-4">
                <p className="whitespace-pre-line text-sm leading-relaxed [overflow-wrap:anywhere]">
                  {item.captionExcerpt}
                </p>
                <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                  {item.deliveryLabel !== null && `${item.deliveryLabel} · `}
                  {item.metaLabel}
                </p>
                {decides && (
                  <div className="mt-2">
                    <RoundsNote rounds={item.rounds} />
                  </div>
                )}
                {decides && item.reviewerComments !== null && item.reviewerComments > 0 && (
                  <p
                    className="mt-2 text-xs text-slate-700 dark:text-slate-200"
                    data-testid="reviewer-comments"
                  >
                    {R.reviewerComments(item.reviewerComments)} — abra o post pelo link do e-mail
                    para ler antes de aprovar.
                  </p>
                )}
                {canComment && commentAction !== undefined && (
                  <BatchComment
                    item={item}
                    action={commentAction}
                    needsName={needsName}
                    decides={decides}
                  />
                )}
                {decides && (
                  <ConnectionBoundary>
                    <ApproveOne
                      action={action}
                      postUlid={item.postUlid}
                      version={item.version}
                      onApproved={onApproved}
                    />
                  </ConnectionBoundary>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * Capa do cartão: o vídeo sem quadro de capa (o servidor manda `previewUrl`
 * nulo) ou a imagem que não chega — antes ou depois da hidratação
 * (`useImageFallback`, T-01) — mostra a reserva no lugar da capa
 * ("Processando…"/"Sem miniatura", senão "Prévia indisponível"), e o vídeo
 * leva o símbolo de play (no Laravel a capa do lote nunca marcava vídeo;
 * B-12, TELAS-429).
 */
function Cover({ cover }: { cover: MagicLinkMedia }) {
  const { failed, imgRef, onError } = useImageFallback();
  return (
    <>
      {cover.previewUrl === null || failed ? (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-2 text-center text-xs text-slate-600 dark:text-slate-400">
          <ImageOff aria-hidden="true" size={20} />
          {cover.previewUrl === null && cover.placeholder !== null
            ? cover.placeholder
            : 'Prévia indisponível'}
        </span>
      ) : (
        // biome-ignore lint/performance/noImgElement: capa por URL assinada de curta duração
        <img
          ref={imgRef}
          src={cover.previewUrl}
          alt=""
          className="absolute inset-0 size-full object-cover"
          loading="lazy"
          onError={onError}
        />
      )}
      {cover.isVideo && (
        <span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-xs text-white">
          <Play aria-hidden="true" size={12} />
          Vídeo
        </span>
      )}
    </>
  );
}

function ApproveOne({
  action,
  postUlid,
  version,
  onApproved,
}: {
  action: DecisionAction;
  postUlid: string;
  version: number;
  onApproved: (data: MagicLinkDecisionData, message: string | undefined) => void;
}) {
  const [state, formAction] = useActionState<MagicLinkDecisionState, FormData>(action, null);
  useEffect(() => {
    if (state?.ok && state.data) {
      onApproved(state.data, state.message);
    }
  }, [state, onApproved]);
  const error =
    state !== null && !state.ok
      ? (state.errors[F.decision]?.[0] ??
        (state.status === 410
          ? `${state.message} ${APPROVAL_MESSAGES.unavailableNext}`
          : generalError(state, [])))
      : null;
  return (
    <form action={formAction} className="mt-3" noValidate>
      <input type="hidden" name={F.postUlid} value={postUlid} />
      <input type="hidden" name={F.decision} value={ApprovalStatus.Approved} />
      {/* A versão que o cartão mostra: se a equipe editou e reenviou o post com a tela
          aberta, a decisão é recusada (409) em vez de aprovar o que não foi visto. */}
      <input type="hidden" name={F.expectedVersion} value={version} />
      {error !== null && (
        <Alert type="error" className="mb-3" data-testid="decision-error">
          {error}
        </Alert>
      )}
      <SubmitButton block className="py-3">
        Aprovar este
      </SubmitButton>
    </form>
  );
}

/**
 * "Comentar este post" no cartão do lote (trilha V): abre o player da capa (quando é vídeo) e o
 * formulário, que manda a versão do cartão (409 se a equipe reenviou). O player só monta aberto
 * (cada vídeo carregaria os metadados à toa).
 */
function BatchComment({
  item,
  action,
  needsName,
  decides,
}: {
  item: MagicLinkBatchItem;
  action: LinkCommentAction;
  needsName: boolean;
  decides: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(0);
  const hasVideo = item.cover !== null && hasPlayableVideo([item.cover]);
  const deliveries =
    hasVideo && item.cover !== null ? linkReviewDeliveries([item.cover], item.deliveryLabel) : [];
  return (
    <details
      className="mt-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
      data-testid="batch-comment"
    >
      <summary className="btn-secondary min-h-11 w-full cursor-pointer list-none py-2.5 text-center [&::-webkit-details-marker]:hidden">
        Comentar este post
      </summary>
      {open && (
        <VideoReviewProvider deliveries={deliveries} canComment={hasVideo} linkMode>
          <div className="mt-3">
            {hasVideo && <VideoReviewPlayer />}
            {decides && (
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                Para pedir ajustes depois de comentar, abra o post pelo link do e-mail.
              </p>
            )}
            {sent > 0 && (
              <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">
                Comentários enviados neste post: {sent}.
              </p>
            )}
            <ConnectionBoundary>
              <LinkCommentForm
                action={action}
                postUlid={item.postUlid}
                expectedVersion={item.version}
                needsName={needsName}
                defaultName=""
                onCommented={() => setSent((value) => value + 1)}
              />
            </ConnectionBoundary>
          </div>
        </VideoReviewProvider>
      )}
    </details>
  );
}
