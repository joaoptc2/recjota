import { ImageOff } from 'lucide-react';
import type { Metadata } from 'next';
import { PostApprovalSection } from '@/components/approvals/post-approval-panel';
import { CommentDoneButton, PostCommentForm } from '@/components/approvals/post-comment-form';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { PostMarkPublished } from '@/components/posts/post-mark-published';
import { PostPublicationSection } from '@/components/posts/post-publication-section';
import { LinkButton } from '@/components/ui/button';
import { Badge, EmptyState } from '@/components/ui/display';
import { ReviewCommentMeta } from '@/components/video/timecode-button';
import { VideoReviewPlayer, VideoReviewProvider } from '@/components/video/video-review-player';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { getPostApprovalPanel } from '@/server/modules/approvals/queries';
import { loadPostDetailPage } from '@/server/modules/posts/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { CLIENT_ROUTES, postPageNoticeText } from '@/shared/panel-notices';
import { POST_ROUTES } from '@/shared/posts-view';
import { PLATFORM_LIMITS } from '@/shared/rules/limits';
import { versionsShownNote } from '@/shared/rules/posts';
import { hasPlayableVideo, VIDEO_REVIEW_MESSAGES } from '@/shared/rules/video-review';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ ulid: string }>;
}): Promise<Metadata> {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    () => loadPostDetailPage(ctx, ulid),
    () => 'Post',
  );
}

const INTERNAL_BADGE =
  'bg-violet-50 text-violet-700 ring-violet-600/20 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/30';

/**
 * `/painel/posts/<ulid>` (POSTS-184 a POSTS-186, TELAS-163): `view` no post
 * (post de outro cliente → 403; inexistente ou excluído → 404). Selos de
 * status e aprovação, versão, legenda, primeiro comentário, tipo, conta,
 * agendamento no fuso do cliente com o UTC ao lado e os contadores, e a
 * "Conversa" (comentários internos só para a agência).
 *
 * Além do Laravel (POSTS-186, TELAS-421): o caminho de volta para o
 * cliente, "Editar post" para quem pode editar, as mídias em ordem, a
 * campanha e o autor, e o histórico de versões (a prova do que mudou e
 * quando; as 20 mais recentes, com "Mostrando as 20 versões mais recentes
 * de N." quando há mais). Comentários mostram a versão a que se referem e mantêm as
 * quebras de linha (POSTS-321).
 */
export default async function PostPage({
  params,
  searchParams,
}: {
  params: Promise<{ ulid: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  const post = await withPageErrors(() => loadPostDetailPage(ctx, ulid));
  const approval = await withPageErrors(() => getPostApprovalPanel(ctx, ulid));
  // Retorno do "Enviar para aprovação" do composer (POSTS-076, POSTS-077, TELAS-069).
  const notice = postPageNoticeText(await searchParams);
  const { state, counters } = post;
  // As 20 mais recentes (VERSIONS_PER_POST), sem "ver todas": o histórico completo
  // fica no banco (B-05; ARQUITETURA §18).
  const versionsNote = versionsShownNote(post.versions.length, post.versionsTotal);
  // Revisão de vídeo (ESPEC-FASE-5, V.5): com um vídeo que toca em alguma entrega, o player fica
  // no lugar da grade de mídias e a conversa ganha o tempo, a mídia e "Marcar como feito".
  const hasVideo = post.review.deliveries.some((delivery) => hasPlayableVideo(delivery.media));

  return (
    <PageFeedbackProvider initial={notice} consumeUrlNotice>
      <VideoReviewProvider
        deliveries={hasVideo ? post.review.deliveries : []}
        canComment={hasVideo && post.permissions.canComment}
      >
        <BackLink href={CLIENT_ROUTES.show(post.client.ulid)}>{post.client.name}</BackLink>
        <PageHeader
          titleOnMobile
          title="Post"
          subtitle={post.client.name}
          actions={
            post.permissions.canEdit ? (
              <LinkButton href={POST_ROUTES.edit(post.ulid)} variant="secondary">
                Editar post
              </LinkButton>
            ) : undefined
          }
        />
        <div className="mt-4 grid grid-cols-1 gap-4 lg:mt-6 lg:grid-cols-3">
          <section className="card min-w-0 p-4 lg:col-span-2" aria-label="Conteúdo do post">
            <div className="flex flex-wrap items-center gap-2" data-testid="post-status">
              <Badge classes={state.statusClasses}>{state.statusLabel}</Badge>
              <Badge classes={state.approvalClasses}>{state.approvalLabel}</Badge>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                versão {state.version}
              </span>
            </div>

            <p
              className="mt-4 whitespace-pre-line text-sm [overflow-wrap:anywhere]"
              data-testid="post-caption"
            >
              {post.caption ?? 'Sem legenda.'}
            </p>

            {post.firstComment !== null && (
              <div className="mt-4 rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-800/60">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Primeiro comentário
                </p>
                <p className="mt-1 whitespace-pre-line [overflow-wrap:anywhere]">
                  {post.firstComment}
                </p>
              </div>
            )}

            {hasVideo && <VideoReviewPlayer className="mt-4" />}
            {!hasVideo && post.media.length > 0 && (
              <ol
                className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-5"
                aria-label="Mídias do post"
              >
                {post.media.map((item, index) => (
                  <li
                    key={item.ulid}
                    className="relative aspect-square min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800"
                  >
                    {item.thumbUrl !== null ? (
                      // biome-ignore lint/performance/noImgElement: miniatura autenticada (rota com a policy)
                      <img
                        src={item.thumbUrl}
                        alt={item.filename}
                        loading="lazy"
                        className="size-full object-cover"
                      />
                    ) : (
                      <span className="flex size-full flex-col items-center justify-center gap-1 p-1 text-center text-[10px] text-slate-600 dark:text-slate-400">
                        <ImageOff aria-hidden="true" size={16} />
                        <span className="sr-only">{item.filename}: </span>
                        {item.processingStatus === 'pending' ? 'Processando…' : 'Sem miniatura'}
                      </span>
                    )}
                    <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 text-[10px] font-semibold text-white">
                      {index + 1}
                    </span>
                  </li>
                ))}
              </ol>
            )}

            <dl className="mt-5 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-xs text-slate-500 dark:text-slate-400">Tipo</dt>
                <dd>{post.typeLabel}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-slate-500 dark:text-slate-400">Conta</dt>
                <dd className="[overflow-wrap:anywhere]">{post.accountLabel}</dd>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <dt className="text-xs text-slate-500 dark:text-slate-400">Agendamento</dt>
                <dd data-testid="post-schedule">{post.scheduleLabel}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-slate-500 dark:text-slate-400">Campanha</dt>
                <dd className="[overflow-wrap:anywhere]">{post.campaignName ?? 'Sem campanha'}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-slate-500 dark:text-slate-400">Criado por</dt>
                <dd className="[overflow-wrap:anywhere]">{post.authorName ?? '—'}</dd>
              </div>
            </dl>

            <div className="mt-5 flex flex-wrap gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>
                {counters.length}/{PLATFORM_LIMITS.captionMaxChars} caracteres
              </span>
              <span>
                · {counters.hashtags}/{PLATFORM_LIMITS.hashtagsMax} hashtags
              </span>
              <span>
                · {counters.mentions}/{PLATFORM_LIMITS.mentionsMax} menções
              </span>
            </div>
          </section>

          <div className="min-w-0 space-y-4 lg:col-span-1">
            {post.publication !== null && (
              <PostPublicationSection postUlid={post.ulid} publication={post.publication} />
            )}
            {post.markPublished !== null && (
              <PostMarkPublished postUlid={post.ulid} view={post.markPublished} />
            )}
            <PostApprovalSection panel={approval} />
            <section className="card min-w-0" aria-labelledby="conversa">
              <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <h2 id="conversa" className="text-sm font-semibold">
                  Conversa
                </h2>
              </header>
              {post.comments.length === 0 ? (
                <EmptyState title="Nenhum comentário">
                  {hasVideo
                    ? VIDEO_REVIEW_MESSAGES.emptyVideoComments
                    : 'Comentários internos e do cliente aparecem aqui, presos à versão do post. Escreva o primeiro abaixo; o cliente também comenta ao pedir ajustes pelo link de aprovação.'}
                </EmptyState>
              ) : (
                <ul>
                  {post.comments.map((comment) => (
                    <li
                      key={comment.id}
                      className="border-b border-slate-100 px-4 py-3 last:border-0 dark:border-slate-800"
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <p className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
                          {comment.authorName}
                        </p>
                        {comment.isInternal && <Badge classes={INTERNAL_BADGE}>interno</Badge>}
                      </div>
                      <ReviewCommentMeta comment={comment} />
                      <p className="mt-1 whitespace-pre-line text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                        {comment.body}
                      </p>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        {comment.createdAtLabel}
                        {comment.version !== null && ` · versão ${comment.version}`}
                      </p>
                      {comment.canMarkDone && comment.ulid !== null && (
                        <CommentDoneButton
                          postUlid={post.ulid}
                          commentUlid={comment.ulid}
                          done={comment.done}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <PostCommentForm
                postUlid={post.ulid}
                canComment={post.permissions.canComment}
                canCommentInternally={post.permissions.canCommentInternally}
              />
            </section>
          </div>

          <section className="card min-w-0 lg:col-span-3" aria-labelledby="versoes">
            <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <h2 id="versoes" className="text-sm font-semibold">
                Histórico de versões
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Cada mudança no que o cliente vê gera uma versão; a aprovação vale para uma versão.
              </p>
              {versionsNote !== null && (
                <p
                  className="mt-1 text-xs text-slate-600 dark:text-slate-300"
                  data-testid="versions-note"
                >
                  {versionsNote}
                </p>
              )}
            </header>
            {post.versions.length === 0 ? (
              <EmptyState title="Nenhuma versão registrada">
                A primeira versão é gravada ao salvar o post pelo composer.
              </EmptyState>
            ) : (
              <ol data-testid="post-versions">
                {post.versions.map((version) => (
                  // Autor e data em linha própria: na mesma linha flex, o resumo com
                  // overflow-wrap:anywhere era espremido até quebrar no meio da palavra
                  // ("Rascunh|o criado") a 390 px.
                  <li
                    key={version.version}
                    className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-slate-100 px-4 py-2.5 text-sm last:border-0 dark:border-slate-800"
                  >
                    <span className="shrink-0 font-medium">
                      versão {version.version}
                      {version.sentAs !== null && (
                        <span className="font-normal text-slate-600 dark:text-slate-300">
                          {' '}
                          · {version.sentAs}
                        </span>
                      )}
                    </span>
                    <span
                      className="min-w-0 flex-1 basis-40 [overflow-wrap:break-word]"
                      data-testid="version-summary"
                    >
                      {version.summary ?? '—'}
                    </span>
                    <span className="min-w-0 basis-full text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
                      {version.authorName ?? 'Sistema'} · {version.createdAtLabel}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </VideoReviewProvider>
    </PageFeedbackProvider>
  );
}
