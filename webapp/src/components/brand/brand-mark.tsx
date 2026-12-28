import { cn } from '@/components/ui/cn';

/**
 * Símbolo da RecJota (brand book v1.0, 2026): ponto de gravação vermelho dentro
 * dos colchetes de timecode. Os colchetes usam `currentColor` (tinta no claro,
 * papel no escuro); o ponto é sempre REC RED (#E63946), a única cor de acento.
 * Decorativo por padrão: quem precisa de nome acessível passa `title`.
 */
export function BrandMark({ className, title }: { className?: string; title?: string }) {
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: decorativo (aria-hidden) sem `title`; com `title`, o <title> vem abaixo
    <svg
      viewBox="0 0 48 48"
      className={cn('size-6 shrink-0', className)}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      <g fill="none" stroke="currentColor" strokeWidth="3.6" strokeLinecap="square">
        <path d="M5 15V5h10" />
        <path d="M33 5h10v10" />
        <path d="M43 33v10H33" />
        <path d="M15 43H5V33" />
      </g>
      <circle cx="24" cy="24" r="8.5" fill="#E63946" />
    </svg>
  );
}

/**
 * Logotipo horizontal: símbolo + "REC JOTA" em mono com tracking aberto ("REC"
 * vermelho, "JOTA" na cor do texto). `descriptor` acrescenta "MARKETING MÉDICO".
 */
export function BrandLogo({
  className,
  descriptor = false,
}: {
  className?: string;
  descriptor?: boolean;
}) {
  return (
    <span className={cn('inline-flex items-center gap-3', className)}>
      <BrandMark className="size-8" />
      <span className="flex flex-col leading-none">
        <span className="font-mono text-[0.95rem] font-semibold tracking-[0.32em]">
          <span className="text-rec">REC</span> JOTA
        </span>
        {descriptor ? (
          <span className="mt-1.5 font-mono text-[0.6rem] font-medium tracking-[0.28em] opacity-75">
            MARKETING MÉDICO
          </span>
        ) : null}
      </span>
      <span className="sr-only">RecJota</span>
    </span>
  );
}
