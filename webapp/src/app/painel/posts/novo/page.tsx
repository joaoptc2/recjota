import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { PostClientPicker } from '@/components/posts/post-client-picker';
import { PostComposer } from '@/components/posts/post-composer';
import { withPageErrors } from '@/server/lib/page-guards';
import { getNewPostPage } from '@/server/modules/posts/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { CLIENT_ROUTES, withPanelError } from '@/shared/panel-notices';

export const metadata: Metadata = { title: 'Novo post' };

/**
 * `/painel/posts/novo` (POSTS-142, POSTS-164, POSTS-167, TELAS-055,
 * TELAS-156): `posts.create`; o cliente pelo `?cliente=` (padrão: o primeiro
 * por nome; alheio → 403; inexistente → 404; nenhum cliente → volta para
 * Clientes com o erro). Usuário do cliente vai para `/portal` (layout do
 * painel).
 */
export default async function NewPostPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const result = await withPageErrors(() => getNewPostPage(ctx, query));
  if (result.kind === 'no-client') {
    redirect(withPanelError(CLIENT_ROUTES.list, 'sem-cliente-posts'));
  }
  const { data, clientOptions } = result;
  return (
    <>
      <BackLink href={CLIENT_ROUTES.show(data.client.ulid)}>{data.client.name}</BackLink>
      <PageHeader titleOnMobile title="Novo post" subtitle={data.client.name} />
      <div className="mt-4 lg:mt-6">
        <PostComposer
          key={data.client.ulid}
          data={data}
          clientPicker={
            <PostClientPicker options={clientOptions} selectedUlid={data.client.ulid} />
          }
        />
      </div>
    </>
  );
}
