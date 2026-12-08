import Link from 'next/link';
import { EmptyState } from '@/components/ui/display';
import { type CalendarPostItem, CLEAR_FILTERS_FOCUS_ID } from '@/shared/calendar-view';
import { CalendarThumb } from './calendar-thumb';

/**
 * Grade de feed 3×N (POSTS-195, TELAS-139): simula o perfil do Instagram com
 * o que já foi publicado, do mais recente ao mais antigo — quadrados com a
 * miniatura da primeira mídia (rota autenticada, carregamento preguiçoso),
 * "❏" quando o post tem mais de uma mídia e o link para o post. O nome do
 * link diz a data da publicação e o texto do post (no Laravel o quadrado só
 * tinha a imagem decorativa e a dica `title`, TELAS-430).
 */
export function FeedGrid({
  posts,
  aggregated,
  filtered,
  clearFiltersHref,
}: {
  posts: readonly CalendarPostItem[];
  aggregated: boolean;
  filtered: boolean;
  clearFiltersHref: string;
}) {
  if (posts.length === 0) {
    return (
      <div className="card" data-testid="calendar-empty">
        {filtered ? (
          <EmptyState
            title="Nada publicado com estes filtros"
            action={{
              label: 'Limpar filtros',
              href: clearFiltersHref,
              focusAfterNavigation: CLEAR_FILTERS_FOCUS_ID,
            }}
          >
            A grade mostra só o que já foi publicado. Tire os filtros, ou use ← para ver os meses
            anteriores.
          </EmptyState>
        ) : (
          <EmptyState title="Nada publicado ainda">
            A grade simula o perfil do Instagram e mostra apenas o que já foi publicado. Use ← para
            ver os meses anteriores.
          </EmptyState>
        )}
      </div>
    );
  }
  return (
    <ul className="mx-auto grid max-w-2xl grid-cols-3 gap-0.5" data-testid="feed-grid">
      {posts.map((post) => (
        <li key={post.ulid} className="min-w-0">
          <Link
            href={post.href}
            prefetch={false}
            title={post.publishedLabel}
            aria-label={`Publicado em ${post.publishedLabel}${aggregated ? ` (${post.clientName})` : ''}: ${post.listText}`}
            className="relative block aspect-square overflow-hidden bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:bg-slate-800"
          >
            <CalendarThumb thumb={post.thumb} />
            {post.mediaCount > 1 && (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 rounded bg-black/60 px-1 text-[10px] text-white"
              >
                ❏
              </span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}
