import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { AgencyNameProvider } from '@/components/errors/agency-name';
import { ServiceWorkerRegistration } from '@/components/pwa/service-worker-registration';
import { FocusAfterLogin } from '@/components/ui/focus-after-login';
import { ToastProvider } from '@/components/ui/toast';
import { getShellBranding } from '@/server/modules/shell/queries';
import { THEME_INIT_SCRIPT } from '@/shared/theme';
// Fontes da identidade servidas pelo próprio app (CSP `font-src 'self'`), antes do CSS global.
import '@fontsource-variable/inter';
import '@fontsource-variable/inter-tight';
import '@fontsource-variable/jetbrains-mono';
import './globals.css';

/**
 * Layout raiz. Toda página é dinâmica (o nonce do CSP é novo a cada
 * requisição e o branding vem do banco). Título das abas: "{tela} — {agência}"
 * (TELAS-017/030); o portal troca a agência pelo cliente no próprio layout.
 * `noindex, nofollow` em toda tela (TELAS-390).
 */
export async function generateMetadata(): Promise<Metadata> {
  // Dinâmica antes de ler o banco: o build não pré-renderiza com o .env de produção.
  await connection();
  const branding = await getShellBranding();
  return {
    title: { default: branding.name, template: `%s — ${branding.name}` },
    applicationName: branding.name,
    description: 'Gestão de conteúdo, aprovação e publicação no Instagram.',
    appleWebApp: { capable: true, title: branding.name, statusBarStyle: 'default' },
    icons: {
      icon: [
        { url: '/icons/icon.svg', type: 'image/svg+xml' },
        { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      ],
      apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
    },
    formatDetection: { telephone: false },
    // Nenhuma tela entra em buscador (TELAS-390, ARQUITETURA §15): o painel e o portal
    // pedem login, e as telas públicas e o link mágico só servem a quem recebeu o link.
    robots: { index: false, follow: false },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f4efe6' },
    { media: '(prefers-color-scheme: dark)', color: '#0a0a0a' },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  // O mesmo nome do título das abas (com reserva no .env se o banco cair), para a aba do 500.
  const agencyName = (await getShellBranding()).name;

  return (
    // A classe `dark` é posta pelo script antes da hidratação: o atributo
    // difere do HTML do servidor de propósito.
    <html lang="pt-BR" className="h-full" suppressHydrationWarning>
      <head>
        <script
          nonce={nonce}
          // biome-ignore lint/security/noDangerouslySetInnerHtml: script fixo do tema (src/shared/theme.ts), sem dado do usuário
          dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }}
          suppressHydrationWarning
        />
      </head>
      <body className="min-h-full font-sans">
        <AgencyNameProvider name={agencyName}>
          <ToastProvider>{children}</ToastProvider>
        </AgencyNameProvider>
        <ServiceWorkerRegistration />
        {/* Foco no título da página depois de entrar (§15). */}
        <FocusAfterLogin />
      </body>
    </html>
  );
}
