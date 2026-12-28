'use client';

import { ImageOff, Play } from 'lucide-react';
import { useActionState, useCallback, useEffect, useRef, useState } from 'react';
import type { MagicLinkCommentState, MagicLinkDecisionState } from '@/app/_actions/approvals';
import { fieldErrors, generalError } from '@/components/auth/form-state';
import {
  focusFirstInvalidField,
  focusUnclaimedSince,
  hasFieldErrors,
} from '@/components/feedback/field-error-focus';
import { Alert } from '@/components/ui/display';
import { FieldError, fieldA11y, Input, Label, Textarea } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { useImageFallback } from '@/components/ui/image-fallback';
import { SubmitButton } from '@/components/ui/submit-button';
import { ReviewCommentMeta } from '@/components/video/timecode-button';
import { VideoReviewPlayer, VideoReviewProvider } from '@/components/video/video-review-player';
import type {
  ClientRoundsView,
  MagicLinkComment,
  MagicLinkCommentData,
  MagicLinkDecisionData,
  MagicLinkMedia,
  MagicLinkPostView,
  ReviewDelivery,
  ReviewMedia,
  WhatChangedView,
} from '@/shared/approvals-view';
import { ApprovalLinkAccess } from '@/shared/enums/approval-link-access';
import { ApprovalStatus } from '@/shared/enums/approval-status';
import { linkPostTitle, APPROVAL_ROLE_MESSAGES as R } from '@/shared/rules/approval-roles';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import { hasPlayableVideo, VIDEO_REVIEW_MESSAGES as V } from '@/shared/rules/video-review';
import {
  APPROVAL_NAME_MAX,
  APPROVAL_NOTE_MAX,
  COMMENT_BODY_MAX,
  APPROVAL_FORM_FIELDS as F,
} from '@/shared/schemas/approvals';
import { ConnectionBoundary } from './connection-boundary';
import { VideoMomentFields } from './post-comment-form';

/**
 * Tela do link mágico (`approval/post.blade.php`, APROVACAO-109 a 115,
 * TELAS-183 a 185): mídia primeiro, legenda com as quebras, data, formato e
 * prazo; "Aprovar" largo, de um toque, sem confirmação; "Solicitar ajustes"
 * e "Reprovar" abrem cada um o seu formulário, **um por vez** — `<details>`
 * com o mesmo `name` (o navegador fecha o outro sozinho, também sem
 * JavaScript; no Laravel os dois ficavam sempre abertos porque o Alpine não
 * carregava, APROVACAO-112, TELAS-216). Cada formulário é uma Server Action
 * (funciona sem JavaScript, Adaptações para a VPS, itens 5 e 25).
 *
 * Depois de decidir, a tela mostra o estado decidido e a conversa a partir
 * do retorno da ação, sem reler a página (cada leitura conta um uso do
 * link). O foco vai para a mensagem de sucesso (o botão clicado some); no
 * erro geral, o foco fica no botão (indisponível por `aria-disabled` durante o
 * envio, nunca `disabled`) e a mensagem aparece junto dele, com o texto
 * digitado preservado (no Laravel a nota voltava vazia, APROVACAO-079); na
 * nota obrigatória (ou no nome) recusada, o foco vai ao campo, que o leitor de
 * tela lê com o erro (ARQUITETURA §15, "Erro de campo depois do envio").
 *
 * Fase 5 (ESPEC-FASE-5, A-D6 e FA.5): o link tem um acesso. "Decide" é a tela de sempre, com
 * "Comentários de revisores (N)" acima dos botões; "Só comenta" mostra a faixa "Você foi convidado
 * a revisar…" e "Só vê", "Para acompanhar…", sem os botões da decisão (o servidor também recusa,
 * 403). O comentário pelo link é da trilha V.
 */

type DecisionAction = (
  previous: MagicLinkDecisionState,
  formData: FormData,
) => Promise<NonNullable<MagicLinkDecisionState>>;

/** "Comentar" pelo link (trilha V): a Server Action ligada ao token, vinda da página. */
export type LinkCommentAction = (
  previous: MagicLinkCommentState,
  formData: FormData,
) => Promise<NonNullable<MagicLinkCommentState>>;

/** As mídias do link no formato do player ("Vídeo 1", "Foto 2" pela posição no post). */
export function linkReviewDeliveries(
  media: readonly MagicLinkMedia[],
  deliveryLabel: string | null,
): ReviewDelivery[] {
  const items: ReviewMedia[] = media.map((item, index) => ({
    key: item.ulid,
    kind: item.isVideo ? 'video' : 'image',
    label: `${item.isVideo ? 'Vídeo' : 'Foto'} ${index + 1}`,
    videoUrl: item.videoUrl,
    posterUrl: item.previewUrl,
    alt: item.altText,
    durationMs: item.durationMs,
    processing: item.isVideo && item.videoUrl === null && item.placeholder === 'Processando…',
  }));
  const number = deliveryLabel === null ? null : Number(/^V(\d+)$/.exec(deliveryLabel)?.[1] ?? NaN);
  return [
    {
      key: 'atual',
      number: number !== null && Number.isFinite(number) ? number : null,
      label: deliveryLabel ?? 'Versão atual',
      media: items,
    },
  ];
}

interface Draft {
  note: string;
  name: string;
}

interface Decided {
  statusLabel: string;
  message: string | null;
}

export function MagicLinkPostScreen({
  view,
  action,
  commentAction,
}: {
  view: MagicLinkPostView;
  action: DecisionAction;
  commentAction?: LinkCommentAction;
}) {
  const hasVideo = hasPlayableVideo(view.media);
  const deliveries = hasVideo ? linkReviewDeliveries(view.media, view.deliveryLabel) : [];
  return (
    <VideoReviewProvider
      deliveries={deliveries}
      canComment={hasVideo && view.canComment && commentAction !== undefined}
      linkMode
    >
      <PostScreen view={view} action={action} commentAction={commentAction} hasVideo={hasVideo} />
    </VideoReviewProvider>
  );
}

function PostScreen({
  view,
  action,
  commentAction,
  hasVideo,
}: {
  view: MagicLinkPostView;
  action: DecisionAction;
  commentAction?: LinkCommentAction;
  hasVideo: boolean;
}) {
  const [decided, setDecided] = useState<Decided | null>(() =>
    view.pending === null ? { statusLabel: view.statusLabel, message: null } : null,
  );
  const [comments, setComments] = useState<MagicLinkComment[]>(view.comments);
  const [drafts, setDrafts] = useState<Record<'changes' | 'reject', Draft>>(() => ({
    changes: { note: '', name: view.recipientName ?? '' },
    reject: { note: '', name: view.recipientName ?? '' },
  }));
  const successRef = useRef<HTMLDivElement>(null);
  const focusSuccess = useRef(false);

  const onDecided = useCallback((data: MagicLinkDecisionData, message: string | undefined) => {
    focusSuccess.current = true;
    setDecided({ statusLabel: data.statusLabel, message: message ?? null });
    setComments(data.comments);
  }, []);
  const onCommented = useCallback((data: MagicLinkCommentData) => {
    setComments(data.comments);
  }, []);
  const canComment = view.canComment && commentAction !== undefined && decided === null;

  useEffect(() => {
    if (decided !== null && focusSuccess.current) {
      focusSuccess.current = false;
      successRef.current?.focus();
    }
  }, [decided]);

  return (
    <>
      <div ref={successRef} tabIndex={-1} className="outline-none" data-testid="decision-feedback">
        {decided?.message && (
          <Alert type="success" className="mb-4" data-testid="decision-success">
            {decided.message}
          </Alert>
        )}
      </div>
      <h1 className="mb-3 text-lg font-semibold">{linkPostTitle(view.access)}</h1>
      {view.access !== ApprovalLinkAccess.Decide && (
        <Alert type="info" className="mb-4" data-testid="link-access-banner">
          {view.access === ApprovalLinkAccess.Comment ? R.linkReviewBanner : R.linkViewBanner}
        </Alert>
      )}

      <article className="card overflow-hidden">
        {hasVideo ? (
          <div className="p-3">
            {view.deliveryLabel !== null && (
              <p className="mb-2 text-sm font-medium">{view.deliveryLabel}</p>
            )}
            <VideoReviewPlayer />
          </div>
        ) : (
          <MediaBlock media={view.media} />
        )}
        <div className="p-4">
          <p
            className="whitespace-pre-line text-sm leading-relaxed [overflow-wrap:anywhere]"
            data-testid="approval-caption"
          >
            {view.caption}
          </p>
          <dl className="mt-4 space-y-1 text-xs text-slate-500 dark:text-slate-400">
            <div className="flex justify-between gap-3">
              <dt>Previsto para</dt>
              <dd className="font-medium text-slate-700 dark:text-slate-200">
                {view.scheduledLabel}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>Formato</dt>
              <dd>{view.typeLabel}</dd>
            </div>
            {decided === null && view.pending?.dueLabel && (
              <div className="flex justify-between gap-3">
                <dt>Prazo para responder</dt>
                <dd>{view.pending.dueLabel}</dd>
              </div>
            )}
          </dl>
        </div>
      </article>

      <WhatChanged view={view.whatChanged} />
      {canComment && commentAction !== undefined && (
        <section className="card mt-4 p-4" aria-labelledby="comentar-link">
          <h2 id="comentar-link" className="text-sm font-semibold">
            Comentar
          </h2>
          {view.access === ApprovalLinkAccess.Decide && (
            <p
              className="mt-1 text-sm text-slate-600 dark:text-slate-300"
              data-testid="finish-hint"
            >
              {V.finishHint}
            </p>
          )}
          <ConnectionBoundary>
            <LinkCommentForm
              action={commentAction}
              postUlid={view.postUlid}
              needsName={view.needsName}
              defaultName={view.recipientName ?? ''}
              onCommented={onCommented}
            />
          </ConnectionBoundary>
        </section>
      )}
      {view.access !== ApprovalLinkAccess.Decide ? null : decided !== null ? (
        <div className="card mt-4 p-4 text-center" data-testid="already-decided">
          <p className="text-sm font-medium">Este post já foi decidido.</p>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Situação atual: {decided.statusLabel}.
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {view.reviewerComments !== null && (
            <p
              className="text-sm text-slate-700 dark:text-slate-200"
              data-testid="reviewer-comments"
            >
              {R.reviewerComments(view.reviewerComments)}
              {view.reviewerComments > 0 && ' — leia na conversa abaixo antes de decidir.'}
            </p>
          )}
          <RoundsNote rounds={view.rounds} />
          <ConnectionBoundary>
            <DecisionForm
              action={action}
              postUlid={view.postUlid}
              decision={ApprovalStatus.Approved}
              onDecided={onDecided}
            />
          </ConnectionBoundary>
          {(['changes', 'reject'] as const).map((kind) => (
            <details key={kind} name="decisao" className="group" data-testid={`decision-${kind}`}>
              <summary
                className={`btn-secondary w-full cursor-pointer list-none py-3 text-center [&::-webkit-details-marker]:hidden ${
                  kind === 'reject' ? 'text-rose-700! dark:text-rose-300!' : ''
                }`}
              >
                {kind === 'changes' ? 'Solicitar ajustes' : 'Reprovar'}
              </summary>
              <div className="card mt-3 p-4">
                <ConnectionBoundary>
                  <DecisionForm
                    action={action}
                    postUlid={view.postUlid}
                    decision={
                      kind === 'changes' ? ApprovalStatus.ChangesRequested : ApprovalStatus.Rejected
                    }
                    draft={drafts[kind]}
                    onDraft={(draft) => setDrafts((current) => ({ ...current, [kind]: draft }))}
                    onDecided={onDecided}
                  />
                </ConnectionBoundary>
              </div>
            </details>
          ))}
        </div>
      )}

      {comments.length > 0 && <Conversation comments={comments} />}
    </>
  );
}

const DECISION_COPY = {
  [ApprovalStatus.ChangesRequested]: {
    id: 'ajustes',
    label: 'O que precisa mudar?',
    submit: 'Enviar pedido de ajuste',
  },
  [ApprovalStatus.Rejected]: {
    id: 'reprovar',
    label: 'Por que reprovar?',
    submit: 'Confirmar reprovação',
  },
} as const;

function DecisionForm({
  action,
  postUlid,
  decision,
  draft,
  onDraft,
  onDecided,
}: {
  action: DecisionAction;
  postUlid: string;
  decision: ApprovalStatus;
  draft?: Draft;
  onDraft?: (draft: Draft) => void;
  onDecided: (data: MagicLinkDecisionData, message: string | undefined) => void;
}) {
  const [state, formAction] = useActionState<MagicLinkDecisionState, FormData>(action, null);
  const guard = useFormSizeGuard(state);
  /** O formulário enviado e quem tinha o foco no envio (o botão, ou o campo do Enter). */
  const submitted = useRef<{ form: HTMLFormElement; focus: ReadonlyArray<Element | null> } | null>(
    null,
  );
  useEffect(() => {
    if (state?.ok && state.data) {
      onDecided(state.data, state.message);
    }
  }, [state, onDecided]);
  // A nota obrigatória (ou o nome) recusada: o foco vai ao campo, com o erro à vista e lido pelo
  // leitor de tela (ARQUITETURA §15, "Erro de campo depois do envio").
  useEffect(() => {
    const sent = submitted.current;
    if (sent === null || !hasFieldErrors(state)) {
      return;
    }
    submitted.current = null;
    if (sent.form.isConnected && focusUnclaimedSince(sent.focus)) {
      focusFirstInvalidField(sent.form);
    }
  }, [state]);

  const copy =
    decision === ApprovalStatus.Approved
      ? null
      : DECISION_COPY[decision as keyof typeof DECISION_COPY];
  const fields = [F.note, F.name, F.decision];
  const general = guard.error ?? generalError(state, fields);
  const message =
    state !== null && !state.ok && state.status === 410 && general !== null
      ? `${general} ${APPROVAL_MESSAGES.unavailableNext}`
      : general;
  const decisionError = fieldErrors(state, F.decision)?.[0];
  const errorText = decisionError ?? message;

  return (
    <form
      action={formAction}
      onSubmit={(event) => {
        guard.onSubmit(event);
        if (!event.defaultPrevented) {
          submitted.current = {
            form: event.currentTarget,
            focus: [document.activeElement, (event.nativeEvent as SubmitEvent).submitter ?? null],
          };
        }
      }}
      noValidate
    >
      <input type="hidden" name={F.postUlid} value={postUlid} />
      <input type="hidden" name={F.decision} value={decision} />
      {copy !== null && draft !== undefined && onDraft !== undefined && (
        <>
          <Label htmlFor={`nota-${copy.id}`}>{copy.label}</Label>
          <Textarea
            {...fieldA11y(`nota-${copy.id}`, fieldErrors(state, F.note))}
            name={F.note}
            rows={3}
            maxLength={APPROVAL_NOTE_MAX}
            value={draft.note}
            onChange={(event) => onDraft({ ...draft, note: event.target.value })}
            placeholder="Escreva com suas palavras. A equipe recebe exatamente isto."
          />
          <FieldError id={`nota-${copy.id}`} messages={fieldErrors(state, F.note)} />
          <Label htmlFor={`nome-${copy.id}`} className="mt-3">
            Seu nome
          </Label>
          <Input
            {...fieldA11y(`nome-${copy.id}`, fieldErrors(state, F.name))}
            name={F.name}
            type="text"
            autoComplete="name"
            maxLength={APPROVAL_NAME_MAX}
            value={draft.name}
            onChange={(event) => onDraft({ ...draft, name: event.target.value })}
            placeholder="Para a equipe saber quem pediu"
          />
          <FieldError id={`nome-${copy.id}`} messages={fieldErrors(state, F.name)} />
        </>
      )}
      {errorText !== null && errorText !== undefined && (
        <Alert
          type="error"
          className={copy === null ? 'mb-3' : 'mt-3'}
          data-testid="decision-error"
        >
          {errorText}
        </Alert>
      )}
      <SubmitButton
        block
        className={copy === null ? 'py-3.5 text-base' : 'mt-3'}
        pendingLabel="Enviando…"
      >
        {copy === null ? 'Aprovar' : copy.submit}
      </SubmitButton>
    </form>
  );
}

function MediaBlock({ media }: { media: MagicLinkMedia[] }) {
  const [first] = media;
  if (first === undefined) {
    return null;
  }
  return (
    <>
      <div className="relative aspect-square bg-slate-100 dark:bg-slate-800">
        <Preview item={first} />
        {media.length > 1 && (
          <span className="absolute right-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-xs text-white">
            1/{media.length}
          </span>
        )}
      </div>
      {media.length > 1 && (
        <ul className="flex gap-1.5 overflow-x-auto p-2" aria-label="Todas as mídias do post">
          {media.map((item) => (
            <li
              key={item.key}
              className="relative size-14 shrink-0 overflow-hidden rounded bg-slate-100 dark:bg-slate-800"
            >
              <StripThumb item={item} />
              {item.isVideo && (
                <Play
                  aria-hidden="true"
                  size={14}
                  className="absolute left-1 top-1 text-white drop-shadow"
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * Miniatura da tira do carrossel: vídeo sem quadro de capa (o servidor manda
 * `thumbUrl` nulo) ou imagem que não chega mostra a reserva — "Processando…"
 * ou "Sem miniatura", como a fila e a biblioteca —, nunca a imagem quebrada
 * (B-12, TELAS-429), também quando o erro chega antes da hidratação
 * (`useImageFallback`, T-01).
 */
function StripThumb({ item }: { item: MagicLinkMedia }) {
  const { failed, imgRef, onError } = useImageFallback();
  if (item.thumbUrl === null || failed) {
    return (
      <span className="flex size-full flex-col items-center justify-center gap-0.5 p-0.5 text-center text-[9px] leading-tight text-slate-600 dark:text-slate-400">
        <ImageOff aria-hidden="true" size={14} />
        {item.placeholder ?? 'Sem miniatura'}
      </span>
    );
  }
  return (
    // biome-ignore lint/performance/noImgElement: miniatura por URL assinada de curta duração
    <img
      ref={imgRef}
      src={item.thumbUrl}
      alt=""
      className="size-full object-cover"
      loading="lazy"
      onError={onError}
    />
  );
}

/**
 * Prévia principal: sem URL (vídeo sem quadro) mostra o texto da reserva do
 * servidor; a imagem que não chega — antes ou depois da hidratação
 * (`useImageFallback`, T-01) — mostra "Prévia indisponível".
 */
function Preview({ item }: { item: MagicLinkMedia }) {
  const { failed, imgRef, onError } = useImageFallback();
  if (item.previewUrl === null || failed) {
    return (
      <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-2 text-center text-xs text-slate-600 dark:text-slate-400">
        <ImageOff aria-hidden="true" size={20} />
        {item.previewUrl === null && item.placeholder !== null
          ? item.placeholder
          : 'Prévia indisponível'}
        {item.isVideo && (
          <span className="flex items-center gap-1">
            <Play aria-hidden="true" size={12} />
            Vídeo
          </span>
        )}
      </span>
    );
  }
  return (
    <>
      {/* biome-ignore lint/performance/noImgElement: preview por URL assinada de curta duração */}
      <img
        ref={imgRef}
        src={item.previewUrl}
        alt={item.altText}
        className="absolute inset-0 size-full object-cover"
        onError={onError}
      />
      {item.isVideo && (
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="rounded-full bg-black/60 p-3 text-white">
            <Play aria-hidden="true" size={22} />
            <span className="sr-only">Vídeo</span>
          </span>
        </span>
      )}
    </>
  );
}

export function Conversation({ comments }: { comments: MagicLinkComment[] }) {
  return (
    <section className="card mt-5" aria-labelledby="conversa-link">
      <h2
        id="conversa-link"
        className="border-b border-slate-200 px-4 py-3 text-sm font-semibold dark:border-slate-800"
      >
        Conversa
      </h2>
      <ul>
        {comments.map((comment) => (
          <li
            key={comment.key}
            className="border-b border-slate-100 px-4 py-3 last:border-0 dark:border-slate-800"
          >
            <p className="text-sm font-medium [overflow-wrap:anywhere]">{comment.authorName}</p>
            <ReviewCommentMeta comment={comment} />
            <p className="mt-1 whitespace-pre-line text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
              {comment.body}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {comment.createdAtLabel}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Contador de rodadas para o cliente e, perto de "Solicitar ajustes", o aviso de rodada extra. */
export function RoundsNote({ rounds }: { rounds: ClientRoundsView }) {
  if (rounds.extraWarning !== null) {
    return (
      <Alert type="info" data-testid="rounds-extra-warning">
        {rounds.extraWarning}
      </Alert>
    );
  }
  if (rounds.counter === null) {
    return null;
  }
  return (
    <p className="text-sm text-slate-700 dark:text-slate-200" data-testid="rounds-counter">
      {rounds.counter}
    </p>
  );
}

/** "O que mudou na V2" (V-D14): os pedidos da entrega anterior que a equipe marcou como feitos. */
export function WhatChanged({ view }: { view: WhatChangedView | null }) {
  if (view === null) {
    return null;
  }
  return (
    <section
      className="card mt-4 p-4 text-sm"
      aria-labelledby="o-que-mudou-link"
      data-testid="what-changed"
    >
      <h2 id="o-que-mudou-link" className="font-semibold">
        {view.title}
      </h2>
      <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">{V.whatChangedHint}</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {view.items.map((item) => (
          <li key={item.key} className="whitespace-pre-line [overflow-wrap:anywhere]">
            {item.timecodeLabel !== null && (
              <span className="font-medium tabular-nums">[{item.timecodeLabel}] </span>
            )}
            {item.body}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * "Comentar" pelo link (V.4 item 2): texto, o momento do vídeo e, sem destinatário com nome,
 * "Seu nome". Não relê a página (cada leitura conta um uso do link): a conversa nova vem no
 * retorno. No erro, o texto fica; no sucesso, o campo volta vazio e o foco fica no botão.
 */
export function LinkCommentForm({
  action,
  postUlid,
  expectedVersion,
  needsName,
  defaultName,
  onCommented,
}: {
  action: LinkCommentAction;
  postUlid: string;
  /** No lote, a versão do cartão (409 se mudou). */
  expectedVersion?: number;
  needsName: boolean;
  defaultName: string;
  onCommented: (data: MagicLinkCommentData) => void;
}) {
  const [state, formAction] = useActionState<MagicLinkCommentState, FormData>(action, null);
  const guard = useFormSizeGuard(state);
  const [round, setRound] = useState(0);
  const [body, setBody] = useState('');
  const [name, setName] = useState(defaultName);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const handled = useRef<MagicLinkCommentState>(null);
  const submitted = useRef<{ form: HTMLFormElement; focus: ReadonlyArray<Element | null> } | null>(
    null,
  );
  useEffect(() => {
    if (state === null || handled.current === state) {
      return;
    }
    handled.current = state;
    if (state.ok && state.data) {
      onCommented(state.data);
      setBody('');
      setRound((value) => value + 1);
    }
  }, [state, onCommented]);
  useEffect(() => {
    const sent = submitted.current;
    if (sent === null || !hasFieldErrors(state)) {
      return;
    }
    submitted.current = null;
    if (sent.form.isConnected && focusUnclaimedSince(sent.focus)) {
      focusFirstInvalidField(sent.form);
    }
  }, [state]);
  const idPrefix = `comentario-${postUlid}`;
  const bodyErrors = fieldErrors(state, F.body);
  const nameErrors = fieldErrors(state, F.name);
  const general = guard.error ?? generalError(state, [F.body, F.name, F.timecode, F.mediaUlid]);
  const failed = state !== null && !state.ok ? state : null;
  return (
    <form
      action={formAction}
      onSubmit={(event) => {
        guard.onSubmit(event);
        if (!event.defaultPrevented) {
          submitted.current = {
            form: event.currentTarget,
            focus: [document.activeElement, (event.nativeEvent as SubmitEvent).submitter ?? null],
          };
        }
      }}
      noValidate
      className="mt-3"
    >
      <input type="hidden" name={F.postUlid} value={postUlid} />
      {expectedVersion !== undefined && (
        <input type="hidden" name={F.expectedVersion} value={expectedVersion} />
      )}
      <Label htmlFor={`${idPrefix}-texto`}>Seu comentário</Label>
      <Textarea
        {...fieldA11y(`${idPrefix}-texto`, bodyErrors)}
        ref={bodyRef}
        name={F.body}
        rows={3}
        maxLength={COMMENT_BODY_MAX}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        placeholder="O que precisa mudar neste ponto?"
      />
      <FieldError id={`${idPrefix}-texto`} messages={bodyErrors} />
      <VideoMomentFields
        key={round}
        idPrefix={idPrefix}
        initialTimecode={failed?.values?.timecode ?? ''}
        initialMedia={failed?.values?.mediaUlid ?? ''}
        timecodeErrors={fieldErrors(state, F.timecode)}
        mediaErrors={fieldErrors(state, F.mediaUlid)}
        focusRef={bodyRef}
        currentOnly
      />
      {needsName && (
        <>
          <Label htmlFor={`${idPrefix}-nome`} className="mt-3">
            Seu nome
          </Label>
          <Input
            {...fieldA11y(`${idPrefix}-nome`, nameErrors)}
            name={F.name}
            type="text"
            autoComplete="name"
            maxLength={APPROVAL_NAME_MAX}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Para a equipe saber quem comentou"
          />
          <FieldError id={`${idPrefix}-nome`} messages={nameErrors} />
        </>
      )}
      <div aria-live="polite">
        {general !== null && (
          <Alert type="error" live={false} className="mt-3" data-testid="link-comment-error">
            {general}
          </Alert>
        )}
        {state?.ok && (
          <Alert type="success" live={false} className="mt-3" data-testid="link-comment-success">
            {state.message}
          </Alert>
        )}
      </div>
      <SubmitButton className="mt-3 min-h-11" pendingLabel="Enviando…">
        Comentar
      </SubmitButton>
    </form>
  );
}
