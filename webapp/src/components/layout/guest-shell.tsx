import type { ReactNode } from 'react';
import { BrandMark } from '@/components/brand/brand-mark';
import { Card } from '@/components/ui/display';
import { getShellBranding } from '@/server/modules/shell/queries';

/**
 * Casca das telas públicas (layout `guest` do Laravel, TELAS-030/AUTH-178):
 * coluna estreita centralizada, nome da agência em destaque, subtítulo,
 * formulário num cartão e o rodapé de ajuda.
 */
export async function GuestShell({
  subtitle = 'Gestão de conteúdo e aprovações',
  children,
}: {
  subtitle?: ReactNode;
  children: ReactNode;
}) {
  const branding = await getShellBranding();
  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-10">
      <main id="conteudo" className="w-full max-w-sm">
        <div className="mb-8 text-center [overflow-wrap:anywhere]">
          <BrandMark className="mx-auto mb-4 size-10 text-slate-950 dark:text-slate-50" />
          <p className="font-display text-2xl font-semibold tracking-tight">{branding.name}</p>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>
        </div>

        <Card className="p-6">{children}</Card>

        <p className="mt-6 text-center text-xs text-slate-500 dark:text-slate-400 [overflow-wrap:anywhere]">
          {branding.supportEmail ? (
            <>
              Precisa de ajuda?{' '}
              <a className="underline" href={`mailto:${branding.supportEmail}`}>
                {branding.supportEmail}
              </a>
            </>
          ) : (
            'Precisa de ajuda? Fale com a agência que convidou você.'
          )}
        </p>
      </main>
    </div>
  );
}
