import type { CSSProperties, ReactNode } from 'react';
import type { MagicLinkBrand } from '@/shared/approvals-view';
import { readableTextColor } from '@/shared/rules/color';

/**
 * Casca das telas do link mágico (layout `approval` do Laravel,
 * APROVACAO-108): coluna estreita pensada para o celular (aberta de dentro
 * do app de e-mail), cabeçalho com o logo do cliente ou a inicial na cor
 * dele, nome do cliente e subtítulo, e o rodapé "Enviado por {agência}".
 * Sem menu nem nada técnico: quem abre não tem conta. O logo vem por URL
 * assinada (o visitante não tem sessão; no Laravel não carregava,
 * APROVACAO-210). Nome do cliente longo e sem espaço quebra em qualquer
 * ponto: a 390 px a tela não alarga.
 */
export function ApprovalShell({
  brand,
  agencyName,
  subtitle = 'Aprovação de conteúdo',
  children,
}: {
  brand: MagicLinkBrand | null;
  agencyName: string;
  subtitle?: ReactNode;
  children: ReactNode;
}) {
  // A letra da inicial é branca ou preta, a que der mais contraste com a cor do cliente.
  const style = brand
    ? ({
        '--portal-primary': brand.primaryColor,
        '--portal-on-primary': readableTextColor(brand.primaryColor),
      } as CSSProperties)
    : undefined;
  return (
    <div className="min-h-dvh bg-slate-50 dark:bg-slate-950" style={style}>
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex max-w-lg items-center gap-3 px-4 py-3">
          {brand?.logoUrl ? (
            // biome-ignore lint/performance/noImgElement: logo por URL assinada de curta duração
            <img
              src={brand.logoUrl}
              alt=""
              className="size-9 shrink-0 rounded-lg bg-white object-contain"
              data-testid="approval-logo"
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-(--portal-primary,#0a0a0a) text-sm font-semibold text-(--portal-on-primary,#fff) dark:ring-1 dark:ring-white/20"
            >
              {brand?.initial ?? '?'}
            </span>
          )}
          <div className="min-w-0">
            <p
              className="text-sm font-semibold [overflow-wrap:anywhere]"
              data-testid="approval-client"
            >
              {brand?.clientName ?? agencyName}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
          </div>
        </div>
      </header>
      <main id="conteudo" className="mx-auto max-w-lg px-4 py-5 pb-16">
        {children}
      </main>
      <footer className="px-4 pb-8 text-center text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
        Enviado por {brand?.agencyName ?? agencyName}
      </footer>
    </div>
  );
}

/** Tela "Link indisponível" (APROVACAO-116, TELAS-187): o motivo e o próximo passo. */
export function LinkUnavailable({ reason, next }: { reason: string; next: string }) {
  return (
    <div className="card p-6 text-center" data-testid="link-unavailable">
      <h1 className="text-base font-semibold">Este link não está mais válido</h1>
      <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{reason}</p>
      <p className="mt-4 text-sm text-slate-600 dark:text-slate-300">{next}</p>
    </div>
  );
}
