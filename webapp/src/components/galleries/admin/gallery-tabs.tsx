import NextLink from 'next/link';
import { cn } from '@/components/ui/cn';
import {
  GALLERY_ROUTES,
  GALLERY_TAB_LABELS,
  GALLERY_TABS,
  type GalleryTab,
} from '@/shared/galleries-view';

/**
 * Abas da galeria (F.6.1, `?aba=`): links comuns (funcionam sem JavaScript e cada aba tem
 * endereço próprio), a atual com `aria-current="page"`. No celular viram chips roláveis na
 * horizontal (só a faixa rola; a página não ganha rolagem lateral); no desktop, uma linha.
 */
export function GalleryTabs({
  galleryUlid,
  current,
  counts = {},
}: {
  galleryUlid: string;
  current: GalleryTab;
  counts?: Partial<Record<GalleryTab, number>>;
}) {
  return (
    <nav aria-label="Seções da galeria" className="-mx-4 min-w-0 sm:mx-0">
      <ul className="flex gap-2 overflow-x-auto px-4 pb-1 sm:flex-wrap sm:overflow-visible sm:px-0">
        {GALLERY_TABS.map((tab) => {
          const active = tab === current;
          const count = counts[tab];
          return (
            <li key={tab} className="shrink-0">
              <NextLink
                href={GALLERY_ROUTES.show(galleryUlid, tab)}
                prefetch={false}
                scroll={false}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
                  active
                    ? 'border-slate-950 bg-slate-950 text-slate-50 dark:border-slate-50 dark:bg-slate-50 dark:text-slate-950'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800',
                )}
              >
                {GALLERY_TAB_LABELS[tab]}
                {count !== undefined && count > 0 && (
                  <span className="font-mono text-xs tabular-nums">{count}</span>
                )}
              </NextLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
