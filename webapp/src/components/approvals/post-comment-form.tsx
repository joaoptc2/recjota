'use client';

import { Fragment, useActionState, useEffect, useState } from 'react';
import { type CommentState, comentarNoPost } from '@/app/_actions/approvals';
import { fieldErrors, generalError } from '@/components/auth/form-state';
import { Alert } from '@/components/ui/display';
import { Checkbox, FieldError, fieldA11y, Label, Textarea } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import { COMMENT_BODY_MAX, APPROVAL_FORM_FIELDS as F } from '@/shared/schemas/approvals';

/**
 * "Escrever um comentário" na conversa do post (`ApprovalQueue::comment`,
 * APROVACAO-058, APROVACAO-130): até 2000 caracteres, preso à versão atual;
 * "Interno — o cliente não vê" só para quem pode (APROVACAO-104). Depois de
 * enviar, o campo volta vazio (só o campo é recriado; o botão continua
 * montado, com o foco) e a caixa "Interno" volta desmarcada (no Laravel
 * ficava marcada, APROVACAO-206).
 */
export function PostCommentForm({
  postUlid,
  canComment,
  canCommentInternally,
}: {
  postUlid: string;
  canComment: boolean;
  canCommentInternally: boolean;
}) {
  const [state, formAction] = useActionState<CommentState, FormData>(comentarNoPost, null);
  const guard = useFormSizeGuard(state);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (state?.ok) {
      setRound((value) => value + 1);
    }
  }, [state]);
  if (!canComment) {
    return null;
  }
  const errors = fieldErrors(state, F.body);
  const general = guard.error ?? generalError(state, [F.body]);
  return (
    <form
      action={formAction}
      onSubmit={guard.onSubmit}
      className="border-t border-slate-200 p-4 dark:border-slate-800"
      noValidate
    >
      <input type="hidden" name={F.postUlid} value={postUlid} />
      <Fragment key={round}>
        <Label htmlFor="novo-comentario">Novo comentário</Label>
        <Textarea
          {...fieldA11y('novo-comentario', errors)}
          name={F.body}
          rows={3}
          maxLength={COMMENT_BODY_MAX}
          defaultValue={state !== null && !state.ok ? (state.values?.body ?? '') : ''}
          placeholder="Escrever um comentário"
        />
        <FieldError id="novo-comentario" messages={errors} />
        {canCommentInternally && (
          <Checkbox name={F.internal} label="Interno — o cliente não vê" className="mt-2" />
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
      <SubmitButton className="mt-3" pendingLabel="Enviando…">
        Comentar
      </SubmitButton>
    </form>
  );
}
