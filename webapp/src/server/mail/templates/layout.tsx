import 'server-only';
import { createContext, type ReactNode, useContext } from 'react';
import type { AgencyBranding } from '../branding';

/**
 * Moldura comum a todos os e-mails (APROVACAO-150): o endereço do sistema
 * (o nome da agência no cabeçalho leva a ele, como o `APP_NAME` linkado do
 * Laravel) e o ano do rodapé. `renderMail` a fornece; sem ela (testes de um
 * componente solto), o cabeçalho fica sem link e o rodapé sem o ano.
 */
export interface MailFrame {
  appUrl: string | null;
  year: number | null;
}

export const MailFrameContext = createContext<MailFrame>({ appUrl: null, year: null });

/**
 * Layout dos e-mails com o branding da agência (nome e cor primária),
 * em tabelas e estilos inline — o que os clientes de e-mail entendem.
 * Renderizado no servidor (worker) por `render.tsx`. Cabeçalho com o nome da
 * agência (link para o sistema) e rodapé em pt-BR "© {ano} {agência}." com o
 * e-mail de suporte (no Laravel, "All rights reserved." em inglês e o nome
 * do `.env`, APROVACAO-150, CLIENTES-280).
 */

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export function MailLayout({
  branding,
  preview,
  children,
}: {
  branding: AgencyBranding;
  /** Texto curto que os clientes de e-mail mostram ao lado do assunto. */
  preview?: string;
  children: ReactNode;
}) {
  const frame = useContext(MailFrameContext);
  return (
    <html lang="pt-BR">
      {/* biome-ignore lint/style/noHeadElement: e-mail renderizado à parte, fora das páginas do Next */}
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light" />
        <title>{branding.name}</title>
      </head>
      <body style={{ margin: 0, padding: 0, backgroundColor: '#f4f4f5', fontFamily: FONT }}>
        {preview ? (
          <div style={{ display: 'none', maxHeight: 0, overflow: 'hidden', opacity: 0 }}>
            {preview}
          </div>
        ) : null}
        <table
          role="presentation"
          width="100%"
          cellPadding={0}
          cellSpacing={0}
          style={{ backgroundColor: '#f4f4f5', padding: '24px 12px' }}
        >
          <tbody>
            <tr>
              <td align="center">
                <table
                  role="presentation"
                  width="100%"
                  cellPadding={0}
                  cellSpacing={0}
                  style={{ maxWidth: 560 }}
                >
                  <tbody>
                    <tr>
                      <td
                        style={{
                          padding: '0 4px 16px',
                          fontSize: 20,
                          fontWeight: 700,
                          color: branding.primaryColor,
                        }}
                      >
                        {frame.appUrl === null ? (
                          branding.name
                        ) : (
                          <a
                            href={frame.appUrl}
                            style={{ color: branding.primaryColor, textDecoration: 'none' }}
                          >
                            {branding.name}
                          </a>
                        )}
                      </td>
                    </tr>
                    <tr>
                      <td
                        style={{
                          backgroundColor: '#ffffff',
                          borderRadius: 12,
                          borderTop: `4px solid ${branding.primaryColor}`,
                          padding: '28px 24px',
                          color: '#18181b',
                          fontSize: 16,
                          lineHeight: '24px',
                        }}
                      >
                        {children}
                      </td>
                    </tr>
                    <tr>
                      <td
                        style={{
                          padding: '16px 4px',
                          fontSize: 12,
                          lineHeight: '18px',
                          color: '#52525b',
                        }}
                      >
                        {frame.year === null ? branding.name : `© ${frame.year} ${branding.name}.`}
                        {branding.supportEmail ? (
                          <>
                            {' · Precisa de ajuda? '}
                            <a
                              href={`mailto:${branding.supportEmail}`}
                              style={{ color: '#52525b' }}
                            >
                              {branding.supportEmail}
                            </a>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </td>
            </tr>
          </tbody>
        </table>
      </body>
    </html>
  );
}

export function MailHeading({ children }: { children: ReactNode }) {
  return <h1 style={{ margin: '0 0 16px', fontSize: 22, lineHeight: '28px' }}>{children}</h1>;
}

export function MailText({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return (
    <p
      style={{
        margin: '0 0 16px',
        color: muted ? '#52525b' : '#18181b',
        fontSize: muted ? 14 : 16,
      }}
    >
      {children}
    </p>
  );
}

export function MailButton({
  href,
  color,
  children,
}: {
  href: string;
  color: string;
  children: ReactNode;
}) {
  return (
    <table role="presentation" cellPadding={0} cellSpacing={0} style={{ margin: '8px 0 24px' }}>
      <tbody>
        <tr>
          <td style={{ borderRadius: 8, backgroundColor: color }}>
            <a
              href={href}
              style={{
                display: 'inline-block',
                padding: '12px 20px',
                color: '#ffffff',
                fontWeight: 600,
                textDecoration: 'none',
                borderRadius: 8,
              }}
            >
              {children}
            </a>
          </td>
        </tr>
      </tbody>
    </table>
  );
}

/** Link em texto para quem não consegue clicar no botão. */
export function MailFallbackLink({ href }: { href: string }) {
  return (
    <p style={{ margin: '0 0 16px', fontSize: 13, color: '#52525b', wordBreak: 'break-all' }}>
      Se o botão não funcionar, copie e cole este endereço no navegador:{' '}
      <a href={href} style={{ color: '#52525b' }}>
        {href}
      </a>
    </p>
  );
}

/** Painel cinza (o `mail::panel` do Laravel). */
export function MailPanel({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        margin: '0 0 16px',
        padding: '12px 16px',
        backgroundColor: '#f4f4f5',
        borderRadius: 8,
        color: '#18181b',
        fontSize: 15,
      }}
    >
      {children}
    </div>
  );
}

/**
 * Texto digitado por alguém (legenda, nota da decisão): literal, com as
 * quebras de linha preservadas e quebrando palavras longas — nada de
 * Markdown nem HTML interpretado (APROVACAO-319).
 */
export function MailUserText({ children }: { children: string }) {
  return (
    <p
      style={{
        margin: 0,
        whiteSpace: 'pre-line',
        overflowWrap: 'anywhere',
        wordBreak: 'break-word',
      }}
    >
      {children}
    </p>
  );
}
