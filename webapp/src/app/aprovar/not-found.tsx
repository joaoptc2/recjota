import type { Metadata } from 'next';
import { getShellBranding } from '@/server/modules/shell/queries';

export const metadata: Metadata = {
  title: 'Link não encontrado',
  robots: { index: false, follow: false },
};

/**
 * 404 das telas do link mágico (APROVACAO-333): quem abre não tem conta, então
 * nada de "Voltar ao início" (que levava ao login) nem de "peça a um gestor
 * para revisar o seu papel": o texto diz o que aconteceu e o que fazer.
 */
export default async function MagicLinkNotFound() {
  const branding = await getShellBranding();
  return (
    <div className="min-h-dvh bg-slate-50 px-4 pt-6 pb-16 dark:bg-slate-950">
      <main id="conteudo" className="mx-auto max-w-lg">
        <div role="alert" className="card p-5" data-testid="link-not-found">
          <p className="text-xs text-slate-500 dark:text-slate-400">Erro 404</p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">Link não encontrado</h1>
          <p className="mt-1 text-slate-600 dark:text-slate-300">
            Este link de aprovação não existe ou o post foi removido.
          </p>
          <h2 className="mt-6 text-base font-semibold">O que fazer</h2>
          <p className="mt-2">
            Confira se abriu o link inteiro, direto do e-mail. Se o post foi substituído por uma
            versão nova, peça um link novo à equipe da agência.
          </p>
        </div>
        <p className="mt-6 text-center text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
          {branding.supportEmail ? (
            <>
              Precisa de ajuda?{' '}
              <a className="underline" href={`mailto:${branding.supportEmail}`}>
                {branding.supportEmail}
              </a>
            </>
          ) : (
            `Enviado por ${branding.name}`
          )}
        </p>
      </main>
    </div>
  );
}
