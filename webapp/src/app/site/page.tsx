import type { Metadata } from 'next';
import { Landing } from '@/components/site/landing';
import { getEnv } from '@/server/lib/env';
import { ROUTES } from '@/shared/routes';
import { SITE } from '@/shared/site';

/**
 * Página inicial pública da RecJota. Em produção o domínio do site (`SITE_HOSTS`, ex.:
 * recjota.com.br) chega aqui pela raiz: o proxy reescreve `/` para `/site`. No domínio
 * do painel ela segue acessível em `/site` (prévia). Única tela indexável do app.
 */
export const metadata: Metadata = {
  title: { absolute: 'RecJota | Marketing médico em Recife' },
  description:
    'Gravamos a presença de quem cuida de pessoas: foto, vídeo, edição e gestão de redes para médicos e clínicas em Recife, com aprovação pelo celular.',
  robots: { index: true, follow: true },
  alternates: { canonical: SITE.url },
  openGraph: {
    type: 'website',
    locale: 'pt_BR',
    url: SITE.url,
    siteName: 'RecJota',
    title: 'RecJota | Marketing médico em Recife',
    description: SITE.tagline,
  },
};

export default function SitePage() {
  const clientAreaUrl = new URL(ROUTES.login, getEnv().APP_URL).toString();
  return <Landing clientAreaUrl={clientAreaUrl} year={new Date().getUTCFullYear()} />;
}
