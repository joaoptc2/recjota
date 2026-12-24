import type { Metadata } from 'next';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { PostComposer } from '@/components/posts/post-composer';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadEditPostPage } from '@/server/modules/posts/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { PANEL_NOTICE_PARAM, panelNoticeText } from '@/shared/panel-notices';
import { POST_ROUTES } from '@/shared/posts-view';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ ulid: string }>;
}): Promise<Metadata> {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    () => loadEditPostPage(ctx, ulid),
    () => 'Editar post',
  );
}

/**
 * `/painel/posts/<ulid>/editar` (POSTS-149, POSTS-168, TELAS-156): `update`
 * no post (posts.update no cliente **e** status editável: post alheio ou
 * que não se edita mais → 403; inexistente → 404). O aviso "Rascunho
 * salvo." chega por `?aviso=` (chave conhecida) e sai do endereço depois
 * de mostrado (recarregar não repete o aviso); o próximo salvamento tira o
 * aviso do topo e mostra o próprio retorno junto dos botões. O composer
 * remonta a cada versão ou token de concorrência novo vindo do servidor: a
 * releitura do composer restaurado pelo Voltar do navegador (VS-03) traz o
 * post como está, mesmo quando só o token mudou (troca só de campanha, envio).
 */
export default async function EditPostPage({
  params,
  searchParams,
}: {
  params: Promise<{ ulid: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  const data = await withPageErrors(() => loadEditPostPage(ctx, ulid));
  const notice = panelNoticeText((await searchParams)[PANEL_NOTICE_PARAM]);
  const post = data.post;
  return (
    <>
      <BackLink href={POST_ROUTES.show(ulid)}>Post</BackLink>
      <PageHeader titleOnMobile title="Editar post" subtitle={data.client.name} />
      <div className="mt-4 lg:mt-6">
        <PageFeedbackProvider initial={notice} consumeUrlNotice>
          <PostComposer
            key={`${ulid}:${post?.version ?? 0}:${post?.lockVersion ?? 0}`}
            data={data}
          />
        </PageFeedbackProvider>
      </div>
    </>
  );
}
