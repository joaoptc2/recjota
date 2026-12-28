'use client';

import { type FormEvent, useCallback, useId } from 'react';
import { type MarkPublishedFormState, marcarComoPublicado } from '@/app/_actions/posts';
import { fieldErrors, generalError } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Alert } from '@/components/ui/display';
import { Field, fieldA11y, Input } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import type { PostMarkPublishedView } from '@/shared/posts-view';
import { PERMALINK_MAX } from '@/shared/rules/manual-publish';
import { MARK_PUBLISHED_FIELDS as F } from '@/shared/schemas/publishing';

const CONNECTION_LOST =
  'Sem conexão com o servidor: não deu para saber se o post foi marcado como publicado. Confira a conexão e atualize a página antes de tentar de novo.';

/**
 * "Marcar como publicado" da página do post (Fase 1, o organizador; ARQUITETURA §34): para post
 * aprovado ou agendado. Quem pode publicar posts do cliente vê o formulário curto — "Publicado
 * em" (agora, no fuso do cliente; dá para trocar pela hora em que ele foi ao ar) e o link
 * opcional do post no Instagram —; os outros, o que fazer. Erro de campo fica no campo (com o
 * foco nele); erro geral (o post mudou, a situação não deixa) junto do botão. No sucesso, o aviso
 * vai para o alerta do topo da página (que fica: a tela se atualiza e esta seção sai, dando lugar
 * a "Publicado em … · Ver no Instagram").
 */
export function PostMarkPublished({
  postUlid,
  view,
}: {
  postUlid: string;
  view: PostMarkPublishedView;
}) {
  return (
    <section
      className="card min-w-0 p-4"
      aria-labelledby="marcar-publicado"
      data-testid="post-mark-published"
    >
      <h2 id="marcar-publicado" className="text-sm font-semibold">
        Marcar como publicado
      </h2>
      {view.canMark ? (
        <MarkPublishedForm postUlid={postUlid} view={view} />
      ) : (
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{view.hint}</p>
      )}
    </section>
  );
}

const MarkPublishedForm = withActionConnection(function MarkPublishedForm({
  postUlid,
  view,
  connection,
}: {
  postUlid: string;
  view: Extract<PostMarkPublishedView, { canMark: true }>;
} & ConnectionProp) {
  const showFeedback = usePageFeedback();
  // O aviso do sucesso vai ao alerta do topo (que fica) no mesmo render que traz a tela atualizada
  // pelo `refresh()`, em que o post já está publicado e esta seção não existe mais: um efeito sobre
  // o estado não rodaria, porque o formulário desmonta nesse render.
  const onResult = useCallback(
    (result: MarkPublishedFormState) => {
      if (result?.ok && result.message !== undefined) {
        showFeedback({ ok: true, message: result.message });
      }
    },
    [showFeedback],
  );
  const connected = useConnectedActionState<MarkPublishedFormState>(
    connection,
    marcarComoPublicado,
    null,
    { messages: CONNECTION_LOST, onResult },
  );
  const { state, formAction, draft } = connected;

  const id = useId();
  const dateId = `${id}-publicado-em`;
  const linkId = `${id}-link`;
  const dateErrors = fieldErrors(state, F.publishedAt);
  const linkErrors = fieldErrors(state, F.permalink);
  const general = generalError(state, [F.publishedAt, F.permalink]);
  const failed = state !== null && !state.ok ? state : null;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    connected.onSubmit(event);
  }

  return (
    <form action={formAction} onSubmit={onSubmit} className="mt-3 space-y-3" noValidate>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Postou no Instagram? Registre aqui quando ele foi ao ar.
      </p>
      <input type="hidden" name={F.postUlid} value={postUlid} />
      <input type="hidden" name={F.expectedLockVersion} value={view.lockVersion} />
      {/* O "agora" com que o campo abriu: sem mexer nele, o servidor usa o agora do envio. */}
      <input type="hidden" name={F.publishedAtShown} value={view.nowLocal} />
      <Field
        id={dateId}
        label="Publicado em"
        errors={dateErrors}
        hint={`No fuso do cliente (${view.timeZoneLabel}). Deixe como está se ele foi ao ar agora.`}
      >
        <Input
          {...fieldA11y(dateId, dateErrors)}
          type="datetime-local"
          name={F.publishedAt}
          defaultValue={failed?.values?.publishedAt ?? draft?.[F.publishedAt] ?? view.nowLocal}
        />
      </Field>
      <Field
        id={linkId}
        label="Link do post no Instagram (opcional)"
        errors={linkErrors}
        hint='Copie pelo menu "Compartilhar" do post no Instagram.'
      >
        <Input
          {...fieldA11y(linkId, linkErrors)}
          type="url"
          inputMode="url"
          autoComplete="off"
          name={F.permalink}
          maxLength={PERMALINK_MAX}
          placeholder="https://www.instagram.com/p/…"
          defaultValue={failed?.values?.permalink ?? draft?.[F.permalink] ?? ''}
        />
      </Field>
      <div aria-live="polite">
        {general !== null && (
          <Alert type="error" live={false} data-testid="mark-published-error">
            <span className="[overflow-wrap:anywhere]">{general}</span>
          </Alert>
        )}
      </div>
      {connected.lostAlert !== null && <div>{connected.lostAlert}</div>}
      <SubmitButton pendingLabel="Marcando…">Marcar como publicado</SubmitButton>
    </form>
  );
});
