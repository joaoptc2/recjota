import type { MetadataRoute } from 'next';
import { getShellBranding } from '@/server/modules/shell/queries';
import { pwaShortName } from '@/shared/rules/push';

/**
 * Manifesto do PWA (`/manifest.webmanifest`): nome da agência (salvo em
 * Configurações ou do .env; o curto cortado na última palavra inteira,
 * `pwaShortName`), ícones de public/icons, abre em tela cheia (standalone) a
 * partir de "/", que leva cada um à sua área, e gira com o aparelho (sem
 * `orientation` fixo).
 * Dinâmico: o nome vem do banco e o build não lê o .env de produção.
 */
export const dynamic = 'force-dynamic';

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const branding = await getShellBranding();
  return {
    id: '/',
    name: branding.name,
    short_name: pwaShortName(branding.name),
    description: 'Gestão de conteúdo, aprovação e publicação no Instagram.',
    lang: 'pt-BR',
    dir: 'ltr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    // Sem `orientation`: o app instalado gira com o aparelho (no tablet e na paisagem, o
    // calendário e o quadro de tarefas rendem mais); ARQUITETURA §15, PWA.
    background_color: '#f8fafc',
    theme_color: branding.primaryColor,
    categories: ['business', 'productivity'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      {
        src: '/icons/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
  };
}
