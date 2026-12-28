import { ImageOff, Play } from 'lucide-react';
import type { Metadata } from 'next';
import { PostCommentForm } from '@/components/approvals/post-comment-form';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { LinkButton } from '@/components/ui/button';
import { Alert, Badge, EmptyState } from '@/components/ui/display';
import { ReviewCommentMeta } from '@/components/video/timecode-button';
import { VideoReviewPlayer, VideoReviewProvider } from '@/components/video/video-review-player';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadPortalPostPage } from '@/server/modules/portal/queries';
import { requireClientContext } from '@/server/modules/shell/guards';
import { PORTAL_ROUTES } from '@/shared/approval-queue-view';
import { portalNoCommentsHintFor, QUEUE_MESSAGES } from '@/shared/rules/approval-queue';
import { hasPlayableVideo, VIDEO_REVIEW_MESSAGES } from '@/shared/rules/video-review';

type Params = { params: Promise<{ ulid: string }> };

/**
 * Título da aba ("{tela} — {cliente}", do layout do portal): "Post para
 * revisão"; post inexistente ou que o cliente não vê (404), o do
 * `not-found.tsx`, "Post não disponível"; de outro cliente (403), o da página
 * de acesso negado. O Next só usa o `metadata` do `not-found.tsx` aninhado
 * quando o `notFound()` sai daqui: com um `metadata` fixo na página, o 404
 * ficava com o título "Post para revisão". A leitura é a mesma da página
 * (`loadPortalPostPage`, uma vez por requisição).
 */
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { ulid } = await params;
  const ctx = await requireClientContext();
  return titleOrHttpInterrupt(
    () => loadPortalPostPage(ctx, ulid),
    () => 'Post para revisão',
  );
}

/**
 * `/portal/posts/<ulid>` — "Post para revisão" (APROVACAO-136, APROVACAO-137,
 * TELAS-182): `view` no post (de outro cliente → 403, como no Laravel;
 * inexistente, excluído, em rascunho ou em revisão interna → 404 com a página
 * do portal). Além do Laravel (TELAS-232, TELAS-421): o caminho de volta para
 * "Seu painel", as mídias, a legenda com as quebras de linha, o formulário de
 * comentário e, para quem decide um post aguardando, o caminho para decidir
 * em Aprovações (o cartão do post já aberto).
 */
export default async function PortalPostPage({ params }: Params) {
  const { ulid } = await params;
  const ctx = await requireClientContext();
  const post = await withPageErrors(() => loadPortalPostPage(ctx, ulid));
  // Revisão de vídeo (ESPEC-FASE-5, V.5): com vídeo, o player fica no lugar da grade; quem só
  // acompanha vê o player sem "Comentar neste momento" (o formulário não aparece).
  const hasVideo = post.deliveries.some((delivery) => hasPlayableVideo(delivery.media));

  return (
    <VideoReviewProvider
      deliveries={hasVideo ? post.deliveries : []}
      canComment={hasVideo && post.canComment}
    >
      <BackLink href={PORTAL_ROUTES.home}>Seu painel</BackLink>
      <PageHeader
        variant="portal"
        title="Post para revisão"
        subtitle={post.showClientName ? post.clientName : undefined}
      />
      <article className="card mt-5 min-w-0 p-4" aria-label="Conteúdo do post">
        <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="portal-post-status">
          <Badge classes={post.statusClasses}>{post.statusLabel}</Badge>
          <span className="text-xs text-slate-600 dark:text-slate-400">{post.scheduledLine}</span>
        </div>

        {post.deliveryHeading !== null && (
          <p className="mt-3 text-sm font-medium" data-testid="portal-delivery-heading">
            {post.deliveryHeading}
          </p>
        )}
        {hasVideo && <VideoReviewPlayer className="mt-3" />}
        {!hasVideo && post.media.length > 0 && (
          <ul className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Mídias do post">
            {post.media.map((item, index) => (
              <li
                key={item.key}
                className="relative aspect-square min-w-0 overflow-hidden rounded-lg bg-slate-100 dark:bg-slate-800"
              >
                {(item.previewUrl ?? item.thumbUrl) !== null ? (
                  // biome-ignore lint/performance/noImgElement: prévia autenticada (rota com a policy)
                  <img
                    src={item.previewUrl ?? item.thumbUrl ?? ''}
                    alt={item.alt}
                    loading="lazy"
                    className="size-full object-cover"
                  />
                ) : (
                  <span className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-xs text-slate-600 dark:text-slate-400">
                    <ImageOff aria-hidden="true" size={18} />
                    <span className="sr-only">{item.alt}: </span>
                    {item.placeholder}
                  </span>
                )}
                {item.isVideo && (
                  <span className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                    <Play aria-hidden="true" size={12} />
                    Vídeo
                  </span>
                )}
                <span className="absolute right-1.5 top-1.5 rounded bg-black/60 px-1.5 text-[10px] font-semibold text-white">
                  {index + 1}
                </span>
              </li>
            ))}
          </ul>
        )}

        <p
          className="mt-4 whitespace-pre-line text-sm leading-relaxed [overflow-wrap:anywhere]"
          data-testid="portal-post-caption"
        >
          {post.caption}
        </p>
        <p className="mt-4 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">
          {post.metaLine}
        </p>

        {post.whatChanged !== null && (
          <section
            className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-950 dark:bg-emerald-950/50 dark:text-emerald-100"
            aria-labelledby="o-que-mudou"
            data-testid="what-changed"
          >
            <h2 id="o-que-mudou" className="font-semibold">
              {post.whatChanged.title}
            </h2>
            <p className="mt-0.5 text-xs">{VIDEO_REVIEW_MESSAGES.whatChangedHint}</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {post.whatChanged.items.map((item) => (
                <li key={item.key} className="whitespace-pre-line [overflow-wrap:anywhere]">
                  {item.timecodeLabel !== null && (
                    <span className="font-medium tabular-nums">[{item.timecodeLabel}] </span>
                  )}
                  {item.body}
                </li>
              ))}
            </ul>
          </section>
        )}
        {post.rounds.counter !== null && post.rounds.extraWarning === null && (
          <p
            className="mt-4 text-sm text-slate-700 dark:text-slate-300"
            data-testid="rounds-counter"
          >
            {post.rounds.counter}
          </p>
        )}

        {post.decideHref !== null && (
          <div className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
            {post.rounds.extraWarning !== null && (
              <p className="mb-2" data-testid="rounds-extra-warning">
                {post.rounds.extraWarning}
              </p>
            )}
            <p>Este post aguarda a sua decisão.</p>
            <LinkButton
              href={post.decideHref}
              prefetch={false}
              className="mt-2 px-3 py-1.5 text-xs"
            >
              Decidir em Aprovações
            </LinkButton>
          </div>
        )}
        {post.decideHref === null && post.rounds.extraWarning !== null && (
          <Alert type="info" className="mt-4" data-testid="rounds-extra-warning">
            {post.rounds.extraWarning}
          </Alert>
        )}
        {post.waitingNote !== null && (
          <p className="mt-4 text-sm text-slate-600 dark:text-slate-400">{post.waitingNote}</p>
        )}
      </article>

      <section className="card mt-4 min-w-0" aria-labelledby="comentarios">
        <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <h2 id="comentarios" className="text-sm font-semibold">
            Comentários
          </h2>
        </header>
        {post.comments.length === 0 ? (
          <EmptyState title={QUEUE_MESSAGES.portalNoComments}>
            {hasVideo && post.canComment
              ? VIDEO_REVIEW_MESSAGES.emptyVideoComments
              : portalNoCommentsHintFor(post.decideHref !== null)}
          </EmptyState>
        ) : (
          <ul data-testid="portal-post-comments">
            {post.comments.map((comment) => (
              <li
                key={comment.key}
                className="border-b border-slate-100 px-4 py-3 last:border-0 dark:border-slate-800"
              >
                <p className="text-sm font-medium [overflow-wrap:anywhere]">{comment.authorName}</p>
                <ReviewCommentMeta comment={comment} />
                <p className="mt-1 whitespace-pre-line text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
                  {comment.body}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {comment.createdAtLabel}
                </p>
              </li>
            ))}
          </ul>
        )}
        <PostCommentForm
          postUlid={post.postUlid}
          canComment={post.canComment}
          canCommentInternally={false}
        />
      </section>
    </VideoReviewProvider>
  );
}
