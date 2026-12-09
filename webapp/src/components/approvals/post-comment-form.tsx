'use client';

import {
  type FormEvent,
  Fragment,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { type CommentState, comentarNoPost } from '@/app/_actions/approvals';
import { fieldErrors, generalError } from '@/components/auth/form-state';
import {
  type ActionConnection,
  ActionConnectionBoundary,
  ConnectionLostAlert,
} from '@/components/feedback/action-connection';
import { Alert } from '@/components/ui/display';
import { Checkbox, FieldError, fieldA11y, Label, Textarea } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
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
 * **Sem conexão** (`ActionConnectionBoundary`): o formulário é montado de
 * novo com o texto que estava no campo e a marca, e o aviso "Sem conexão com
 * o servidor…" aparece junto do botão, com o foco; antes a página inteira
 * virava o "Erro 500".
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
    <ActionConnectionBoundary<CommentDraft>>
      {(connection) => (
        <CommentForm
          postUlid={postUlid}
          canCommentInternally={canCommentInternally}
          internal={internal ?? ownInternal}
          onInternalChange={onInternalChange ?? setOwnInternal}
          connection={connection}
        />
      )}
    </ActionConnectionBoundary>
  );
}

interface CommentDraft {
  body: string;
}

function CommentForm({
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
  connection: ActionConnection<CommentDraft>;
}) {
  const [state, formAction] = useActionState<CommentState, FormData>(comentarNoPost, null);
  const guard = useFormSizeGuard(state);
  // Ids próprios: na fila há um formulário por painel aberto (e a página do post tem o seu).
  const fieldId = `${useId()}-novo-comentario`;
  const [round, setRound] = useState(0);
  const { settle } = connection;
  /** O último retorno já tratado (o efeito também roda quando a função da marca muda). */
  const handled = useRef<CommentState>(null);
  useEffect(() => {
    if (state === null || handled.current === state) {
      return;
    }
    handled.current = state;
    settle();
    if (state.ok) {
      setRound((value) => value + 1);
      onInternalChange(false);
    }
  }, [state, settle, onInternalChange]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    guard.onSubmit(event);
    if (event.defaultPrevented) {
      return;
    }
    connection.arm({ body: String(new FormData(event.currentTarget).get(F.body) ?? '') });
  }

  const errors = fieldErrors(state, F.body);
  const general = guard.error ?? generalError(state, [F.body]);
  const failed = state !== null && !state.ok ? state : null;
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
          name={F.body}
          rows={3}
          maxLength={COMMENT_BODY_MAX}
          defaultValue={failed?.values?.body ?? connection.lost?.draft.body ?? ''}
          placeholder="Escrever um comentário"
        />
        <FieldError id={fieldId} messages={errors} />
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
      {connection.lost !== null && (
        <div className="mt-2">
          <ConnectionLostAlert>{APPROVAL_MESSAGES.commentConnectionLost}</ConnectionLostAlert>
        </div>
      )}
      <SubmitButton className="mt-3" pendingLabel="Enviando…">
        Comentar
      </SubmitButton>
    </form>
  );
}
