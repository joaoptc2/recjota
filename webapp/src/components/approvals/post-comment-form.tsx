'use client';

import {
  type FormEvent,
  Fragment,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { type CommentState, comentarNoPost, marcarComoFeito } from '@/app/_actions/approvals';
import { fieldErrors, generalError } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { ActionButton } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import {
  Checkbox,
  FieldError,
  fieldA11y,
  Input,
  Label,
  Select,
  Textarea,
} from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import { useVideoReview } from '@/components/video/video-review-player';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import { formatTimecode, VIDEO_REVIEW_MESSAGES as V } from '@/shared/rules/video-review';
import { COMMENT_BODY_MAX, APPROVAL_FORM_FIELDS as F } from '@/shared/schemas/approvals';

/**
 * "Escrever um comentário" na conversa do post (`ApprovalQueue::comment`,
 * APROVACAO-058, APROVACAO-130): até 2000 caracteres, preso à versão atual;
 * "Interno — o cliente não vê" só para quem pode (APROVACAO-104). Depois de
 * gravar, o campo volta vazio (só os campos são recriados; o botão continua
 * montado, com o foco) e a caixa "Interno" volta desmarcada (no Laravel
 * ficava marcada, APROVACAO-206).
 *
 * **No erro, a marca "Interno" fica** (APROVACAO-103): o React 19 recria os
 * campos não controlados de um `<form action>` depois de cada envio, e eles
 * voltam ao `defaultValue`/`defaultChecked`. O texto volta pelo
 * `defaultValue`; a caixa volta ao que a pessoa deixou marcado (a marca vive
 * fora do formulário e o `defaultChecked` a acompanha; sem JavaScript, a
 * Server Action devolve a marca em `values.internal`). Antes a caixa voltava
 * desmarcada, e o texto corrigido saía público — para o cliente, na conversa
 * do link (e2e em `aprovacao.spec.ts`).
 *
 * **A marca vive fora do cartão na fila** (TELAS-129, como o
 * `$comentarioInterno` do Laravel): a fila passa `internal`/`onInternalChange`,
 * e fechar o painel ou abrir outro post (o formulário é desmontado) não a
 * desmarca. Na página do post e no portal, ela vive aqui, fora da borda de
 * conexão.
 *
 * **Sem conexão** (`withActionConnection`): o formulário é montado de novo
 * com o texto que estava no campo e a marca, e o aviso "Sem conexão com o
 * servidor…" (ou, com a resposta inesperada do servidor, "O servidor não
 * respondeu direito…") aparece junto do botão, com o foco; antes a página
 * inteira virava o "Erro 500".
 */
export function PostCommentForm({
  postUlid,
  canComment,
  canCommentInternally,
  internal,
  onInternalChange,
}: {
  postUlid: string;
  canComment: boolean;
  canCommentInternally: boolean;
  /** A marca "Interno" guardada fora do formulário (a fila); sem ela, fica aqui. */
  internal?: boolean;
  onInternalChange?: (internal: boolean) => void;
}) {
  const [ownInternal, setOwnInternal] = useState(false);
  if (!canComment) {
    return null;
  }
  return (
    <CommentForm
      postUlid={postUlid}
      canCommentInternally={canCommentInternally}
      internal={internal ?? ownInternal}
      onInternalChange={onInternalChange ?? setOwnInternal}
    />
  );
}

const CommentForm = withActionConnection(function CommentForm({
  postUlid,
  canCommentInternally,
  internal,
  onInternalChange,
  connection,
}: {
  postUlid: string;
  canCommentInternally: boolean;
  internal: boolean;
  onInternalChange: (internal: boolean) => void;
} & ConnectionProp) {
  const connected = useConnectedActionState<CommentState>(connection, comentarNoPost, null, {
    messages: APPROVAL_MESSAGES.commentConnectionLost,
  });
  const { state, formAction, draft } = connected;
  const guard = useFormSizeGuard(state);
  // Ids próprios: na fila há um formulário por painel aberto (e a página do post tem o seu).
  const fieldId = `${useId()}-novo-comentario`;
  const [round, setRound] = useState(0);
  /** O último retorno já tratado (o efeito também roda quando a função da marca muda). */
  const handled = useRef<CommentState>(null);
  useEffect(() => {
    if (state === null || handled.current === state) {
      return;
    }
    handled.current = state;
    if (state.ok) {
      setRound((value) => value + 1);
      onInternalChange(false);
    }
  }, [state, onInternalChange]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    guard.onSubmit(event);
    connected.onSubmit(event);
  }

  const errors = fieldErrors(state, F.body);
  const general = guard.error ?? generalError(state, [F.body, F.timecode, F.mediaUlid]);
  const failed = state !== null && !state.ok ? state : null;
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className="border-t border-slate-200 p-4 dark:border-slate-800"
      noValidate
    >
      <input type="hidden" name={F.postUlid} value={postUlid} />
      <Fragment key={round}>
        <Label htmlFor={fieldId}>Novo comentário</Label>
        <Textarea
          {...fieldA11y(fieldId, errors)}
          ref={bodyRef}
          name={F.body}
          rows={3}
          maxLength={COMMENT_BODY_MAX}
          defaultValue={failed?.values?.body ?? draft?.[F.body] ?? ''}
          placeholder="Escrever um comentário"
        />
        <FieldError id={fieldId} messages={errors} />
        <VideoMomentFields
          idPrefix={fieldId}
          initialTimecode={failed?.values?.timecode ?? draft?.[F.timecode] ?? ''}
          initialMedia={failed?.values?.mediaUlid ?? draft?.[F.mediaUlid] ?? ''}
          timecodeErrors={fieldErrors(state, F.timecode)}
          mediaErrors={fieldErrors(state, F.mediaUlid)}
          focusRef={bodyRef}
        />
        {canCommentInternally && (
          <Checkbox
            name={F.internal}
            label="Interno — o cliente não vê"
            className="mt-2"
            defaultChecked={
              failed?.values !== undefined ? failed.values.internal === '1' : internal
            }
            onChange={(event) => onInternalChange(event.currentTarget.checked)}
          />
        )}
      </Fragment>
      <div aria-live="polite" className="mt-2">
        {general !== null && (
          <Alert type="error" live={false}>
            {general}
          </Alert>
        )}
        {state?.ok && (
          <Alert type="success" live={false}>
            {state.message}
          </Alert>
        )}
      </div>
      {connected.lostAlert !== null && <div className="mt-2">{connected.lostAlert}</div>}
      <SubmitButton className="mt-3" pendingLabel="Enviando…">
        Comentar
      </SubmitButton>
    </form>
  );
});

/**
 * Campos da revisão de vídeo no comentário (V.5): "Sobre qual mídia" (com duas ou mais mídias na
 * entrega em tela), "Momento do vídeo (m:ss)" e "Usar o momento atual" (com vídeo). Só aparecem
 * dentro do player (`VideoReviewProvider`); sem vídeo nem carrossel, nada muda no formulário.
 * "Comentar neste momento" do player preenche o tempo e a mídia e põe o foco no texto.
 */
export function VideoMomentFields({
  idPrefix,
  initialTimecode,
  initialMedia,
  timecodeErrors,
  mediaErrors,
  focusRef,
  currentOnly = false,
}: {
  idPrefix: string;
  initialTimecode: string;
  initialMedia: string;
  timecodeErrors?: readonly string[];
  mediaErrors?: readonly string[];
  focusRef: RefObject<HTMLTextAreaElement | null>;
  /** O link comenta só a versão atual: as opções são as da primeira entrega, sempre. */
  currentOnly?: boolean;
}) {
  const review = useVideoReview();
  const [timecode, setTimecode] = useState(initialTimecode);
  const [mediaUlid, setMediaUlid] = useState(initialMedia);
  const lastNonce = useRef(review?.commentRequest?.nonce ?? 0);
  const request = review?.commentRequest ?? null;

  useEffect(() => {
    if (request === null || request.nonce === lastNonce.current) {
      return;
    }
    lastNonce.current = request.nonce;
    setMediaUlid(request.mediaKey);
    if (request.ms !== null) {
      setTimecode(formatTimecode(request.ms));
    }
    focusRef.current?.focus();
  }, [request, focusRef]);

  if (review === null) {
    return null;
  }
  const delivery = currentOnly ? (review.deliveries[0] ?? null) : review.delivery;
  const items = delivery?.media ?? [];
  const hasVideo = items.some((item) => item.kind === 'video');
  if (!hasVideo && items.length <= 1) {
    return null;
  }
  const timeId = `${idPrefix}-tempo`;
  const mediaId = `${idPrefix}-midia`;
  const hintId = `${timeId}-dica`;
  const timeA11y = fieldA11y(timeId, timecodeErrors);
  return (
    <div className="mt-3 space-y-3">
      {items.length > 1 ? (
        <div>
          <Label htmlFor={mediaId}>{V.mediaLabel}</Label>
          <Select
            {...fieldA11y(mediaId, mediaErrors)}
            name={F.mediaUlid}
            className="min-h-11"
            value={items.some((item) => item.key === mediaUlid) ? mediaUlid : ''}
            onChange={(event) => setMediaUlid(event.currentTarget.value)}
          >
            <option value="">Post inteiro</option>
            {items.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </Select>
          <FieldError id={mediaId} messages={mediaErrors} />
        </div>
      ) : (
        <input type="hidden" name={F.mediaUlid} value={mediaUlid} />
      )}
      {hasVideo && (
        <div>
          <Label htmlFor={timeId}>{V.timecodeLabel}</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              {...timeA11y}
              aria-describedby={[timeA11y['aria-describedby'], hintId].filter(Boolean).join(' ')}
              name={F.timecode}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={8}
              placeholder="0:12"
              className="min-h-11 w-28"
              value={timecode}
              onChange={(event) => setTimecode(event.currentTarget.value)}
            />
            <Button
              variant="secondary"
              className="min-h-11 px-3 text-sm"
              onClick={() => {
                const moment = review.currentMoment();
                if (moment === null) {
                  return;
                }
                setMediaUlid(moment.mediaKey);
                if (moment.ms !== null) {
                  setTimecode(formatTimecode(moment.ms));
                }
              }}
            >
              {V.useCurrentMoment}
            </Button>
          </div>
          <p id={hintId} className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            {V.timecodeHint}
          </p>
          <FieldError id={timeId} messages={timecodeErrors} />
        </div>
      )}
    </div>
  );
}

/** "Marcar como feito" / "Desfazer feito" de um pedido do cliente (V-D14; só para quem pode). */
export function CommentDoneButton({
  postUlid,
  commentUlid,
  done,
}: {
  postUlid: string;
  commentUlid: string;
  done: boolean;
}) {
  return (
    <ActionButton
      action={marcarComoFeito.bind(null, postUlid, commentUlid, !done)}
      pendingLabel="Salvando…"
      className="mt-1 min-h-11 px-3 py-1.5 text-xs"
    >
      {done ? V.undoDone : V.markDone}
    </ActionButton>
  );
}
