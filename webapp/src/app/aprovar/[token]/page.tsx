import type { Metadata } from 'next';
import { cache } from 'react';
import { comentarPorLink, decidirPorLink } from '@/app/_actions/approvals';
import { ApprovalShell, LinkUnavailable } from '@/components/approvals/approval-shell';
import { MagicLinkPostScreen } from '@/components/approvals/magic-link-post';
import { Alert } from '@/components/ui/display';
import { getRequestMeta } from '@/server/auth/request-meta';
import { withPageErrors } from '@/server/lib/page-guards';
import { openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { getShellBranding } from '@/server/modules/shell/queries';
import type { MagicLinkPageView } from '@/shared/approvals-view';
import { linkPostTitle } from '@/shared/rules/approval-roles';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';

type Params = Promise<{ token: string }>;

/** Uma abertura por requisição: o título da aba e a página leem a mesma (conta um uso só). */
const load = cache(async (token: string) => {
  const meta = await getRequestMeta();
  return withPageErrors(() => openMagicLinkPost(token, { ip: meta.ip }));
});

function titleOf(view: MagicLinkPageView): string {
  switch (view.kind) {
    case 'post':
      // O mesmo título do <h1>: "Revisar post"/"Acompanhar post" no link que não decide (A-D6).
      return linkPostTitle(view.access);
    case 'unavailable':
      return 'Link indisponível';
    case 'throttled':
      return 'Muitas tentativas';
    default:
      return 'Aprovação';
  }
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const view = await load((await params).token);
  const branding = await getShellBranding();
  return {
    // "{tela} — {cliente, senão agência}" (APROVACAO-108).
    title: { absolute: `${titleOf(view)} — ${view.brand?.clientName ?? branding.name}` },
    robots: { index: false, follow: false },
  };
}

/**
 * `/aprovar/<token>` — o link mágico, sem login (APROVACAO-108 a 117,
 * TELAS-183 a 187). Token inexistente → 404 (página própria do link, sem
 * mandar ao login); link indisponível → o motivo e o próximo passo; limite
 * de requisições → "Muitas tentativas" falando em até uma hora.
 */
export default async function MagicLinkPage({ params }: { params: Params }) {
  const { token } = await params;
  const view = await load(token);
  const branding = await getShellBranding();
  return (
    <ApprovalShell brand={view.brand} agencyName={branding.name}>
      {view.kind === 'post' && (
        <MagicLinkPostScreen
          view={view}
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
