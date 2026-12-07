'use client';

import { ArrowLeft, ArrowRight, ImageOff, LoaderCircle, X } from 'lucide-react';
import {
  type ReactNode,
  useActionState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { autosalvarPost, type ComposerFormState, salvarRascunho } from '@/app/_actions/posts';
import { FormAlerts, fieldErrors } from '@/components/auth/form-state';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Alert, Badge } from '@/components/ui/display';
import { Field, FieldError, fieldA11y, Input, Label, Select, Textarea } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import { PostStatus } from '@/shared/enums/post-status';
import { PostType } from '@/shared/enums/post-type';
import type { ComposerData, ComposerMedia, ComposerPostState } from '@/shared/posts-view';
import { exceedsServerActionBodyLimit, FORM_TOO_LARGE_MESSAGE } from '@/shared/rules/form-size';
import { PLATFORM_LIMITS } from '@/shared/rules/limits';
import {
  applyHashtagSet,
  COMPOSER_MESSAGES,
  captionCounters,
  composerBlockingIssues,
  composerWarnings,
  isComposerEmpty,
  mediaLimitMessage,
  moveMediaItem,
  scheduleHint,
} from '@/shared/rules/posts';
import { POST_CAPTION_MAX, POST_FIRST_COMMENT_MAX, POST_FORM_FIELDS } from '@/shared/schemas/posts';
import { InstagramPreview } from './instagram-preview';
import { MediaPicker } from './media-picker';

/**
 * Composer de post (`PostComposer.php` + `post-composer.blade.php`): editor
 * à esquerda e preview "Como vai aparecer" à direita a partir de 1024 px
 * (abaixo, o preview vai para baixo do editor, POSTS-169). Tudo o que a
 * plataforma recusaria aparece na lista "Resolva antes de enviar para
 * aprovação", calculada aqui a cada mudança (`composerBlockingIssues`, a
 * mesma regra que o servidor confere).
 *
 * É um formulário de verdade: "Salvar rascunho" envia os campos para a
 * Server Action (`salvarRascunho`), que leva à edição do post com
 * "Rascunho salvo.". O salvamento automático manda o mesmo formulário a
 * cada 20 s, só quando algo mudou desde o último salvamento, e nunca
 * interrompe quem escreve: o erro aparece ao lado do indicador.
 *
 * Diferenças do Laravel (ARQUITETURA, seção 18): não cria post vazio; no
 * post novo, o primeiro salvamento automático troca o endereço para o da
 * edição (recarregar não cria outro); mostra situação e versão do post e
 * atualiza o aviso de post aprovado; os erros dos campos aparecem; a
 * edição simultânea é recusada com explicação; os controles das mídias
 * ficam sempre visíveis (no toque, sem depender do passar o mouse).
 */

const AUTOSAVE_EVERY_MS = 20_000;

interface ComposerFields {
  type: PostType;
  caption: string;
  firstComment: string;
  socialAccount: string;
  campaign: string;
  scheduledAt: string;
  media: ComposerMedia[];
}

type AutosaveStatus =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: string }
  | { kind: 'error'; message: string; lastSavedAt: string | null }
  /** Versão desatualizada, post que não se edita mais, sem acesso: para de salvar. */
  | { kind: 'blocked'; message: string };

function contentKey(fields: ComposerFields): string {
  return JSON.stringify({ ...fields, media: fields.media.map((item) => item.ulid) });
}

function MediaThumb({ item }: { item: ComposerMedia }) {
  if (item.thumbUrl !== null) {
    // biome-ignore lint/performance/noImgElement: miniatura autenticada (rota com a policy)
    return <img src={item.thumbUrl} alt="" className="size-full object-cover" />;
  }
  return (
    <span className="flex size-full flex-col items-center justify-center gap-1 p-1 text-center text-[10px] text-slate-600 dark:text-slate-400">
      {item.processingStatus === 'pending' ? (
        <LoaderCircle aria-hidden="true" size={16} className="animate-spin" />
      ) : (
        <ImageOff aria-hidden="true" size={16} />
      )}
      {item.processingStatus === 'pending' ? 'Processando…' : 'Sem miniatura'}
    </span>
  );
}

function StatusLine({ post }: { post: ComposerPostState }) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="composer-status">
      <Badge classes={post.statusClasses}>{post.statusLabel}</Badge>
      <Badge classes={post.approvalClasses}>{post.approvalLabel}</Badge>
      <span className="text-xs text-slate-500 dark:text-slate-400">versão {post.version}</span>
    </div>
  );
}

export function PostComposer({
  data,
  clientPicker,
}: {
  data: ComposerData;
  /** Seletor de cliente do post novo (some quando o post passa a existir). */
  clientPicker?: ReactNode;
}) {
  const [state, formAction, submitting] = useActionState<ComposerFormState, FormData>(
    salvarRascunho,
    null,
  );
  const guard = useFormSizeGuard(state);
  const formRef = useRef<HTMLFormElement>(null);
  const startedNew = data.post === null;

  const [fields, setFields] = useState<ComposerFields>(() => ({ ...data.initial }));
  const [extraAccounts, setExtraAccounts] = useState<string[]>([]);
  const [post, setPost] = useState<ComposerPostState | null>(data.post);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [autosave, setAutosave] = useState<AutosaveStatus>({ kind: 'idle' });
  const savedKey = useRef(contentKey(data.initial));
  const busy = useRef(false);
  /** Hora do último salvamento automático que deu certo (mostrada junto do erro). */
  const lastSavedAt = useRef<string | null>(null);
  // Referências lidas pelo temporizador (sem reiniciar o intervalo a cada tecla).
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const postRef = useRef(post);
  const blockedRef = useRef(false);
  const submittingRef = useRef(submitting);
  submittingRef.current = submitting;
  /** Conteúdo no momento do "Salvar rascunho" (vira o "salvo" quando a resposta chega). */
  const submitKey = useRef<string | null>(null);

  // Resposta do "Salvar rascunho" num post em edição: situação nova, sem recarregar a tela.
  useEffect(() => {
    if (state?.ok && state.data) {
      const saved = state.data;
      setPost(saved.post);
      postRef.current = saved.post;
      if (submitKey.current !== null) {
        savedKey.current = submitKey.current;
      }
    }
  }, [state]);

  const set = useCallback(<K extends keyof ComposerFields>(key: K, value: ComposerFields[K]) => {
    setFields((current) => ({ ...current, [key]: value }));
  }, []);

  const account = data.accounts.find((item) => item.ulid === fields.socialAccount) ?? null;
  const counters = captionCounters(fields.caption);
  const max = PostType.maxMediaItems(fields.type);
  const selectedUlids = useMemo(() => fields.media.map((item) => item.ulid), [fields.media]);
  const blockers = composerBlockingIssues({
    type: fields.type,
    media: fields.media,
    account,
    clientHasAccounts: data.accounts.length > 0,
    caption: fields.caption,
    scheduledAt: fields.scheduledAt,
    timeZone: data.client.timeZone,
    now: new Date(),
  });
  const warnings = composerWarnings({ type: fields.type, media: fields.media, account });
  const hint = scheduleHint(fields.scheduledAt, data.client.timeZone);
  const bestHours = account === null ? null : (data.bestHours[account.ulid] ?? null);
  const approved =
    post !== null && (post.status === PostStatus.Approved || post.status === PostStatus.Scheduled);
  const extraOptions = data.accounts.filter((item) => item.ulid !== fields.socialAccount);
  const showExtra = startedNew && data.accounts.length > 1;

  // Escolher na biblioteca ou "✕": entra no fim (até o máximo do tipo) ou sai (POSTS-068).
  const toggleMedia = useCallback((item: ComposerMedia) => {
    const current = fieldsRef.current;
    if (current.media.some((media) => media.ulid === item.ulid)) {
      setMediaError(null);
      setFields({ ...current, media: current.media.filter((media) => media.ulid !== item.ulid) });
      return;
    }
    if (current.media.length >= PostType.maxMediaItems(current.type)) {
      setMediaError(mediaLimitMessage(current.type));
      return;
    }
    setMediaError(null);
    const next = { ...current, media: [...current.media, item] };
    fieldsRef.current = next;
    setFields(next);
  }, []);

  // Salvamento automático: a cada 20 s, só com mudança desde o último salvamento.
  useEffect(() => {
    const timer = setInterval(() => {
      const form = formRef.current;
      if (form === null || busy.current || submittingRef.current) {
        return;
      }
      const key = contentKey(fieldsRef.current);
      if (key === savedKey.current || blockedRef.current) {
        return;
      }
      if (postRef.current === null && isComposerEmpty(fieldsRef.current)) {
        return;
      }
      const formData = new FormData(form);
      formData.delete(POST_FORM_FIELDS.extraAccounts);
      if (exceedsServerActionBodyLimit(formData.entries())) {
        setAutosave({
          kind: 'error',
          message: FORM_TOO_LARGE_MESSAGE,
          lastSavedAt: lastSavedAt.current,
        });
        return;
      }
      busy.current = true;
      setAutosave({ kind: 'saving' });
      autosalvarPost(formData)
        .then((result) => {
          if (result.ok && result.data) {
            const saved = result.data;
            savedKey.current = key;
            setPost(saved.post);
            lastSavedAt.current = saved.savedAtLabel;
            setAutosave({ kind: 'saved', at: saved.savedAtLabel });
            if (postRef.current === null && window.location.pathname !== saved.editUrl) {
              // Recarregar abre a edição deste post, em vez de um composer novo.
              window.history.replaceState(null, '', saved.editUrl);
            }
            postRef.current = saved.post;
            return;
          }
          // Erro de campo: a mensagem do campo (o salvamento automático não marca os campos).
          const message = result.ok
            ? ''
            : (Object.values(result.errors).flat()[0] ?? result.message);
          const status = result.ok ? 200 : result.status;
          if (status === 403 || status === 404 || status === 409) {
            blockedRef.current = true;
            setAutosave({ kind: 'blocked', message });
          } else {
            setAutosave({ kind: 'error', message, lastSavedAt: lastSavedAt.current });
          }
        })
        .catch(() => {
          setAutosave({
            kind: 'error',
            message:
              'Sem conexão com o servidor. Continue escrevendo: tentamos de novo em 20 segundos.',
            lastSavedAt: lastSavedAt.current,
          });
        })
        .finally(() => {
          busy.current = false;
        });
    }, AUTOSAVE_EVERY_MS);
    return () => clearInterval(timer);
  }, []);

  const errors = (field: string) => fieldErrors(state, field);
  const dateReadOnly = !data.permissions.canSchedule;
  const F = POST_FORM_FIELDS;

  return (
    <>
      {post === null && clientPicker !== undefined && <div className="mb-4">{clientPicker}</div>}
      <form
        ref={formRef}
        action={formAction}
        onSubmit={(event) => {
          submitKey.current = contentKey(fieldsRef.current);
          guard.onSubmit(event);
        }}
        className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px]"
        noValidate
      >
        <input type="hidden" name={F.clientUlid} value={data.client.ulid} />
        <input type="hidden" name={F.postUlid} value={post?.ulid ?? ''} />
        <input type="hidden" name={F.expectedVersion} value={post?.version ?? ''} />
        {fields.media.map((item) => (
          <input key={item.ulid} type="hidden" name={F.media} value={item.ulid} />
        ))}

        <div className="min-w-0 space-y-4">
          {post !== null && <StatusLine post={post} />}

          <FormAlerts
            state={state}
            fields={Object.values(F)}
            className=""
            localError={guard.error}
          />
          {approved && <Alert type="info">{COMPOSER_MESSAGES.approvedEdit}</Alert>}
          {data.removedMediaCount > 0 && (
            <Alert type="info">
              {data.removedMediaCount === 1
                ? 'Uma mídia deste post foi excluída da biblioteca e saiu da seleção. Escolha outra se precisar.'
                : `${data.removedMediaCount} mídias deste post foram excluídas da biblioteca e saíram da seleção. Escolha outras se precisar.`}
            </Alert>
          )}
          {autosave.kind === 'blocked' && (
            <Alert type="error" data-testid="autosave-blocked">
              {autosave.message}
            </Alert>
          )}

          {blockers.length > 0 && (
            <div
              className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm dark:border-rose-900 dark:bg-rose-950/60"
              data-testid="blocking-issues"
            >
              <p className="font-semibold text-rose-800 dark:text-rose-200">
                {COMPOSER_MESSAGES.blockingTitle}
              </p>
              <ul className="mt-2 space-y-1 text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300">
                {blockers.map((issue) => (
                  <li key={issue}>· {issue}</li>
                ))}
              </ul>
            </div>
          )}
          {warnings.map((warning) => (
            <Alert key={warning} type="info">
              {warning}
            </Alert>
          ))}

          <section className="card p-4" aria-label="Tipo e conta">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="post-type" label="Tipo" errors={errors(F.type)}>
                <Select
                  {...fieldA11y('post-type', errors(F.type))}
                  name={F.type}
                  value={fields.type}
                  onChange={(event) => set('type', event.target.value as PostType)}
                >
                  {PostType.values.map((type) => (
                    <option key={type} value={type}>
                      {PostType.label(type)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field id="post-account" label="Conta" errors={errors(F.socialAccount)}>
                <Select
                  {...fieldA11y('post-account', errors(F.socialAccount))}
                  name={F.socialAccount}
                  value={fields.socialAccount}
                  onChange={(event) => set('socialAccount', event.target.value)}
                >
                  <option value="">A definir</option>
                  {data.accounts.map((item) => (
                    <option key={item.ulid} value={item.ulid}>
                      {item.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            {data.accounts.length === 0 && (
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                Este cliente ainda não tem conta do Instagram. Salve o rascunho agora; a conexão das
                contas chega na próxima fase da nova versão (por enquanto, conecte no sistema
                atual).
              </p>
            )}
            {showExtra && extraOptions.length > 0 && (
              <fieldset className="mt-4">
                <legend className="label">Publicar também em</legend>
                <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
                  Cada conta recebe um post independente, com seu próprio ciclo de aprovação. Os
                  posts das contas marcadas nascem ao clicar em "Salvar rascunho", com o conteúdo
                  daquele momento.
                </p>
                <div className="flex flex-wrap gap-3">
                  {extraOptions.map((item) => (
                    <label key={item.ulid} className="flex min-w-0 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        name={F.extraAccounts}
                        value={item.ulid}
                        checked={extraAccounts.includes(item.ulid)}
                        onChange={(event) =>
                          setExtraAccounts((current) =>
                            event.target.checked
                              ? [...current, item.ulid]
                              : current.filter((ulid) => ulid !== item.ulid),
                          )
                        }
                        className="size-4 rounded border-slate-300 accent-brand-600"
                      />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{item.handle}</span>
                    </label>
                  ))}
                </div>
                <FieldError id="post-extra" messages={errors(F.extraAccounts)} />
              </fieldset>
            )}
          </section>

          <section className="card p-4" aria-labelledby="post-media-title">
            <div className="flex items-center justify-between gap-2">
              <h2 id="post-media-title" className="text-sm font-semibold">
                Mídia
              </h2>
              <span
                className="text-xs text-slate-500 dark:text-slate-400"
                data-testid="media-count"
              >
                {fields.media.length}/{max}
              </span>
            </div>
            {(mediaError ?? errors(F.media)?.[0]) && (
              <p
                className="mt-2 text-sm text-rose-600 dark:text-rose-400"
                role="alert"
                data-testid="media-error"
              >
                {mediaError ?? errors(F.media)?.[0]}
              </p>
            )}
            {fields.media.length > 0 && (
              <ol
                className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5"
                aria-label="Mídias do post, na ordem"
              >
                {fields.media.map((item, index) => (
                  <li
                    key={item.ulid}
                    className="min-w-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700"
                    data-testid="selected-media"
                  >
                    <div className="relative aspect-square bg-slate-100 dark:bg-slate-800">
                      <MediaThumb item={item} />
                      <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 text-[10px] font-semibold text-white">
                        {index + 1}
                      </span>
                    </div>
                    <p className="sr-only">{item.filename}</p>
                    <div className="flex justify-between bg-slate-50 dark:bg-slate-800/80">
                      <button
                        type="button"
                        onClick={() => set('media', moveMediaItem(fields.media, index, index - 1))}
                        disabled={index === 0}
                        aria-label={`Mover ${item.filename} para a esquerda`}
                        title="Mover para a esquerda"
                        className="flex flex-1 justify-center py-1.5 text-slate-700 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-brand-600 disabled:opacity-30 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <ArrowLeft aria-hidden="true" size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleMedia(item)}
                        aria-label={`Remover ${item.filename}`}
                        title="Remover"
                        className="flex flex-1 justify-center py-1.5 text-rose-700 hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-brand-600 dark:text-rose-300 dark:hover:bg-rose-950"
                      >
                        <X aria-hidden="true" size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => set('media', moveMediaItem(fields.media, index, index + 1))}
                        disabled={index === fields.media.length - 1}
                        aria-label={`Mover ${item.filename} para a direita`}
                        title="Mover para a direita"
                        className="flex flex-1 justify-center py-1.5 text-slate-700 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-brand-600 disabled:opacity-30 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <ArrowRight aria-hidden="true" size={14} />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
            <Button
              type="button"
              variant="secondary"
              className="mt-3"
              aria-expanded={showPicker}
              aria-controls="post-media-picker"
              onClick={() => setShowPicker((open) => !open)}
            >
              {showPicker ? 'Fechar biblioteca' : 'Escolher da biblioteca'}
            </Button>
            {showPicker && (
              <div
                id="post-media-picker"
                className="mt-4 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
              >
                <MediaPicker
                  clientUlid={data.client.ulid}
                  selected={selectedUlids}
                  onToggle={toggleMedia}
                  canUpload={data.permissions.canUploadMedia}
                />
              </div>
            )}
          </section>

          <section className="card p-4" aria-label="Texto do post">
            <Label htmlFor="post-caption">Legenda</Label>
            <Textarea
              {...fieldA11y('post-caption', errors(F.caption))}
              name={F.caption}
              rows={7}
              maxLength={POST_CAPTION_MAX}
              value={fields.caption}
              onChange={(event) => set('caption', event.target.value)}
              placeholder="Escreva a legenda. Hashtags contam; emojis também."
              className="font-normal"
            />
            <FieldError id="post-caption" messages={errors(F.caption)} />
            <div
              className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs"
              data-testid="caption-counters"
            >
              <span
                className={
                  counters.lengthOver
                    ? 'font-semibold text-rose-600'
                    : 'text-slate-500 dark:text-slate-400'
                }
              >
                {counters.length}/{PLATFORM_LIMITS.captionMaxChars} caracteres
              </span>
              <span
                className={
                  counters.hashtagsOver
                    ? 'font-semibold text-rose-600'
                    : 'text-slate-500 dark:text-slate-400'
                }
              >
                {counters.hashtags}/{PLATFORM_LIMITS.hashtagsMax} hashtags
              </span>
              <span
                className={
                  counters.mentionsOver
                    ? 'font-semibold text-rose-600'
                    : 'text-slate-500 dark:text-slate-400'
                }
              >
                {counters.mentions}/{PLATFORM_LIMITS.mentionsMax} menções
              </span>
              {counters.truncated && (
                <span className="text-amber-700 dark:text-amber-400">
                  corta em {PLATFORM_LIMITS.captionTruncateAt} caracteres no feed
                </span>
              )}
            </div>
            {fields.type === PostType.Story && (
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                Stories não levam legenda na publicação: o texto fica guardado só como anotação do
                post.
              </p>
            )}
            {data.hashtagSets.length > 0 && (
              <fieldset className="mt-3 flex flex-wrap gap-2">
                <legend className="sr-only">Conjuntos de hashtags</legend>
                {data.hashtagSets.map((set_) => (
                  <Button
                    key={set_.ulid}
                    type="button"
                    variant="secondary"
                    className="max-w-full px-3 py-1.5 text-xs [overflow-wrap:anywhere]"
                    title={set_.hashtags.join(' ')}
                    onClick={() => set('caption', applyHashtagSet(fields.caption, set_.hashtags))}
                  >
                    + {set_.name}
                  </Button>
                ))}
              </fieldset>
            )}
            {PostType.acceptsCaption(fields.type) ? (
              <div className="mt-5">
                <Label htmlFor="post-first-comment">Primeiro comentário</Label>
                <Textarea
                  {...fieldA11y('post-first-comment', errors(F.firstComment))}
                  name={F.firstComment}
                  rows={2}
                  maxLength={POST_FIRST_COMMENT_MAX}
                  value={fields.firstComment}
                  onChange={(event) => set('firstComment', event.target.value)}
                  placeholder="Publicado logo após o post — bom lugar para o bloco de hashtags."
                />
                <FieldError id="post-first-comment" messages={errors(F.firstComment)} />
              </div>
            ) : (
              // Story não tem primeiro comentário, mas o texto já digitado continua guardado.
              <input type="hidden" name={F.firstComment} value={fields.firstComment} />
            )}
          </section>

          <section className="card p-4" aria-label="Agendamento e campanha">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="min-w-0">
                <Label htmlFor="post-scheduled-at">Agendar para</Label>
                <Input
                  {...fieldA11y('post-scheduled-at', errors(F.scheduledAt))}
                  type="datetime-local"
                  name={F.scheduledAt}
                  value={fields.scheduledAt}
                  readOnly={dateReadOnly}
                  aria-readonly={dateReadOnly || undefined}
                  onChange={(event) => set('scheduledAt', event.target.value)}
                  className={cn(dateReadOnly && 'bg-slate-50 dark:bg-slate-800/60')}
                />
                <FieldError id="post-scheduled-at" messages={errors(F.scheduledAt)} />
                {dateReadOnly && (
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                    Seu papel não define a data de publicação: um gestor agenda o post.
                  </p>
                )}
                {bestHours !== null && (
                  <p
                    className={cn(
                      'mt-1.5 text-xs',
                      bestHours.sentence
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : 'text-slate-500 dark:text-slate-400',
                    )}
                    data-testid="best-hours"
                  >
                    {bestHours.sentence ?? bestHours.unavailable}
                  </p>
                )}
                {hint !== null && (
                  <p
                    className="mt-1.5 text-xs text-slate-500 dark:text-slate-400"
                    data-testid="schedule-hint"
                  >
                    {hint}
                  </p>
                )}
              </div>
              <Field
                id="post-campaign"
                label="Campanha"
                errors={errors(F.campaign)}
                className="min-w-0"
              >
                <Select
                  {...fieldA11y('post-campaign', errors(F.campaign))}
                  name={F.campaign}
                  value={fields.campaign}
                  onChange={(event) => set('campaign', event.target.value)}
                >
                  <option value="">Sem campanha</option>
                  {data.campaigns.map((campaign) => (
                    <option key={campaign.ulid} value={campaign.ulid}>
                      {campaign.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </section>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <SubmitButton
                variant="secondary"
                pendingLabel="Salvando…"
                disabled={autosave.kind === 'saving' || autosave.kind === 'blocked'}
              >
                Salvar rascunho
              </SubmitButton>
              <Button type="button" disabled aria-describedby="post-send-note">
                Enviar para aprovação
              </Button>
              <span
                className="text-xs text-slate-500 dark:text-slate-400"
                aria-live="polite"
                data-testid="autosave-status"
              >
                {autosave.kind === 'saving' && 'salvando…'}
                {autosave.kind === 'saved' && `salvo automaticamente às ${autosave.at}`}
                {autosave.kind === 'error' &&
                  `Não foi possível salvar automaticamente: ${autosave.message}${
                    autosave.lastSavedAt === null
                      ? ''
                      : ` O último salvamento foi às ${autosave.lastSavedAt}.`
                  }`}
              </span>
            </div>
            <p id="post-send-note" className="text-xs text-slate-500 dark:text-slate-400">
              O envio para aprovação chega na próxima etapa da nova versão. Por enquanto, salve o
              rascunho: ele fica pronto para enviar quando a lista "Resolva antes de enviar para
              aprovação" estiver vazia.
              {!data.permissions.canRequestApproval &&
                ' Seu papel não envia posts para aprovação: quando estiver pronto, avise um gestor.'}
            </p>
          </div>
        </div>

        <aside className="min-w-0 lg:sticky lg:top-6 lg:self-start" aria-label="Como vai aparecer">
          <p className="mb-3 text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Como vai aparecer
          </p>
          <InstagramPreview
            type={fields.type}
            account={account}
            media={fields.media}
            caption={fields.caption}
          />
        </aside>
      </form>
    </>
  );
}
