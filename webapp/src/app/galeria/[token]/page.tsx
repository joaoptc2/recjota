import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import {
  baixarTodas,
  entrarNaGaleria,
  enviarEscolha,
  marcarFoto,
  pedirAjuste,
  registrarAbertura,
  sugerirFoto,
} from '@/app/_actions/gallery-link';
import { EnterGallery } from '@/components/galleries/viewer/enter-gallery';
import { GalleryViewer } from '@/components/galleries/viewer/gallery-viewer';
import { PublicShell } from '@/components/public/public-shell';
import { PublicUnavailable } from '@/components/public/public-unavailable';
import { publicPageMetadata } from '@/server/lib/public-page';
import { loadVisitorPage, type ViewerQuery } from '@/server/modules/galleries/viewer';
import { getShellBranding } from '@/server/modules/shell/queries';

type Params = Promise<{ token: string }>;
type SearchParams = Promise<ViewerQuery>;

/** Uma leitura por requisição (o limite do GET conta uma vez). */
const load = cache((token: string, filtro?: string, pagina?: string) =>
  loadVisitorPage(token, { filtro, pagina }),
);

const CONTACT = 'Olá! Preciso de ajuda com a minha galeria de fotos.';

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Título genérico ("Suas fotos · {agência}"), sem nome nem valor: é o que a prévia do WhatsApp
 * mostra. `noindex` e `no-referrer` (também nos cabeçalhos do proxy). Link inexistente: o
 * `notFound()` sai daqui, para o Next usar o título do `not-found.tsx` (com um título fixo aqui, o
 * 404 ficava com "Suas fotos"). A leitura é a mesma da página (`cache`, uma por requisição).
 */
export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}): Promise<Metadata> {
  const { token } = await params;
  const query = await searchParams;
  const view = await load(token, first(query.filtro), first(query.pagina));
  if (view.kind === 'not_found') {
    notFound();
  }
  const branding = await getShellBranding();
  return publicPageMetadata({ title: `Suas fotos · ${branding.name}` });
}

/**
 * `/galeria/<token>` — o link pessoal da galeria, sem conta (ESPEC-FASES-2-4 F.2.3 e F.6.1):
 * token inexistente, galeria em rascunho ou cliente fora do ar → 404 (`/galeria/not-found.tsx`);
 * revogado, vencido, encerrado ou travado → 200 com o motivo e o próximo passo; sem a sessão do
 * cookie → a entrada (com PIN quando a galeria pede); com a sessão → a grade. As ações ficam
 * ligadas ao token por `.bind` e o token nunca volta no retorno.
 */
export default async function GalleryLinkPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const { token } = await params;
  const query = await searchParams;
  const view = await load(token, first(query.filtro), first(query.pagina));
  if (view.kind === 'not_found') {
    notFound();
  }
  if (view.kind === 'throttled') {
    return (
      <PublicShell agencyName={view.agencyName} contactMessage={CONTACT} hideContact>
        <PublicUnavailable
          title={view.title}
          agencyName={view.agencyName}
          contactMessage={CONTACT}
          testId="gallery-throttled"
        >
          <p>{view.message}</p>
        </PublicUnavailable>
      </PublicShell>
    );
  }
  if (view.kind === 'unavailable') {
    return (
      <PublicShell agencyName={view.agencyName} contactMessage={CONTACT} hideContact>
        <PublicUnavailable
          title={view.title}
          agencyName={view.agencyName}
          contactMessage={CONTACT}
          testId="gallery-unavailable"
        >
          <p>{view.message}</p>
        </PublicUnavailable>
      </PublicShell>
    );
  }
  if (view.kind === 'enter') {
    return (
      <PublicShell agencyName={view.agencyName} contactMessage={CONTACT}>
        <EnterGallery
          needsPin={view.needsPin}
          welcome={view.welcome}
          pinPrompt={view.pinPrompt}
          privacy={view.privacy}
          action={entrarNaGaleria.bind(null, token)}
        />
      </PublicShell>
    );
  }
  return (
    <PublicShell agencyName={view.data.agencyName} contactMessage={CONTACT} wide>
      <GalleryViewer
        data={view.data}
        actions={{
          select: marcarFoto.bind(null, token),
          suggest: sugerirFoto.bind(null, token),
          comment: pedirAjuste.bind(null, token),
          submit: enviarEscolha.bind(null, token),
          zip: baixarTodas.bind(null, token),
          open: registrarAbertura.bind(null, token),
        }}
      />
    </PublicShell>
  );
}
