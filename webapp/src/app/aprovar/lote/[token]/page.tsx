import type { Metadata } from 'next';
import { cache } from 'react';
import { comentarPorLink, decidirPorLink } from '@/app/_actions/approvals';
import { ApprovalShell, LinkUnavailable } from '@/components/approvals/approval-shell';
import { MagicLinkBatchScreen } from '@/components/approvals/magic-link-batch';
import { Alert } from '@/components/ui/display';
import { getRequestMeta } from '@/server/auth/request-meta';
import { withPageErrors } from '@/server/lib/page-guards';
import { openMagicLinkBatch } from '@/server/modules/approvals/magic-link';
import { getShellBranding } from '@/server/modules/shell/queries';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';

type Params = Promise<{ token: string }>;

const load = cache(async (token: string) => {
  const meta = await getRequestMeta();
  return withPageErrors(() => openMagicLinkBatch(token, { ip: meta.ip }));
});

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const view = await load((await params).token);
  const branding = await getShellBranding();
  const title =
    view.kind === 'batch'
      ? 'Aprovações pendentes'
      : view.kind === 'unavailable'
        ? 'Link indisponível'
        : 'Muitas tentativas';
  return {
    title: { absolute: `${title} — ${view.brand?.clientName ?? branding.name}` },
    robots: { index: false, follow: false },
  };
}

/**
 * `/aprovar/lote/<token>` — aprovar vários posts de uma vez, sem login
 * (APROVACAO-118, APROVACAO-119, TELAS-186). Só link de lote abre esta tela
 * (o link pessoal de um post não mostra os demais, APROVACAO-191).
 */
export default async function MagicLinkBatchPage({ params }: { params: Params }) {
  const { token } = await params;
  const view = await load(token);
  const branding = await getShellBranding();
  return (
    // A contagem "{n} aguardando você" fica só abaixo do título, onde a tela a atualiza
    // depois de cada "Aprovar este" (no cabeçalho ela ficaria com o número da abertura).
    <ApprovalShell brand={view.brand} agencyName={branding.name}>
      {view.kind === 'batch' && (
        <MagicLinkBatchScreen
          posts={view.posts}
          access={view.access}
          canComment={view.canComment}
          needsName={view.needsName}
          action={decidirPorLink.bind(null, token)}
          commentAction={comentarPorLink.bind(null, token)}
        />
      )}
      {view.kind === 'unavailable' && (
        <LinkUnavailable reason={view.reason} next={APPROVAL_MESSAGES.unavailableNext} />
      )}
      {view.kind === 'throttled' && (
        <Alert type="error" data-testid="link-throttled">
          <strong className="block">Muitas tentativas em pouco tempo</strong>
          {view.message}
        </Alert>
      )}
    </ApprovalShell>
  );
}
