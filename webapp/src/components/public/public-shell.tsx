import { MessageCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { BrandMark } from '@/components/brand/brand-mark';
import { cn } from '@/components/ui/cn';
import { whatsAppUrl } from '@/shared/rules/whatsapp';
import { SITE } from '@/shared/site';

/** Mensagem padrão do "Falar com a {agência}" (cada área pode trocar). */
export const PUBLIC_CONTACT_MESSAGE = 'Olá! Recebi um link de vocês e preciso de ajuda.';

/** "https://recjota.com.br" → "RECJOTA.COM.BR" (o rodapé da papelaria). */
function siteHost(): string {
  return new URL(SITE.url).host.toLocaleUpperCase('pt-BR');
}

/** Link do WhatsApp da agência (o de `SITE`), com a primeira mensagem já escrita. */
export function publicContactHref(message: string = PUBLIC_CONTACT_MESSAGE): string {
  return whatsAppUrl(SITE.whatsapp, message);
}

/**
 * Botão **Falar com a {agência}**: abre o WhatsApp da agência numa aba nova, sem `Referer` (o
 * endereço da página tem o token). Alvo de 44 px; texto em tinta (a ação principal da tela é outra).
 */
export function PublicContactButton({
  agencyName,
  message,
  className,
  variant = 'secondary',
}: {
  agencyName: string;
  message?: string;
  className?: string;
  variant?: 'primary' | 'secondary';
}) {
  return (
    <a
      href={publicContactHref(message)}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
      className={cn(
        variant === 'primary' ? 'btn-primary' : 'btn-secondary',
        'min-h-11 [overflow-wrap:anywhere]',
        className,
      )}
      data-testid="public-contact"
    >
      <MessageCircle aria-hidden="true" size={18} strokeWidth={1.7} className="shrink-0" />
      Falar com a {agencyName}
    </a>
  );
}

/**
 * Casca das páginas abertas por token, sem conta (ESPEC-FASES-2-4 A.4 e A.19): fundo papel, o
 * símbolo [•] com o nome da agência em mono, um rótulo editorial opcional (`.eyebrow`), a coluna
 * do conteúdo (estreita por padrão; `wide` para a grade de fotos), o botão **Falar com a
 * {agência}** e o rodapé da papelaria ("RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR"). Nada
 * técnico, nada de menu: quem abre não tem conta. Nome longo sem espaço quebra em qualquer ponto
 * (a 320 px a página não alarga).
 */
export function PublicShell({
  agencyName,
  eyebrow,
  wide = false,
  contactMessage,
  hideContact = false,
  children,
}: {
  agencyName: string;
  eyebrow?: ReactNode;
  wide?: boolean;
  contactMessage?: string;
  /** A tela já tem o botão de contato no corpo (estado indisponível). */
  hideContact?: boolean;
  children: ReactNode;
}) {
  const column = wide ? 'max-w-6xl' : 'max-w-lg';
  return (
    <div className="flex min-h-dvh flex-col bg-paper text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="border-b border-slate-200 dark:border-slate-800">
        <div className={cn('mx-auto flex items-center gap-3 px-4 py-3', column)}>
          <BrandMark className="size-7 text-slate-950 dark:text-slate-50" />
          <p
            className="min-w-0 font-mono text-sm font-semibold tracking-[0.28em] uppercase [overflow-wrap:anywhere]"
            data-testid="public-agency"
          >
            {agencyName}
          </p>
        </div>
      </header>
      <main id="conteudo" className={cn('mx-auto w-full flex-1 px-4 pt-5 pb-10', column)}>
        {eyebrow !== undefined && (
          <p className="eyebrow mb-2 [overflow-wrap:anywhere]">{eyebrow}</p>
        )}
        {children}
      </main>
      <footer className="border-t border-slate-200 px-4 pt-5 pb-8 dark:border-slate-800">
        <div className={cn('mx-auto flex flex-col items-center gap-4 text-center', column)}>
          {!hideContact && <PublicContactButton agencyName={agencyName} message={contactMessage} />}
          <p className="font-mono text-[0.6875rem] tracking-[0.18em] text-slate-600 uppercase [overflow-wrap:anywhere] dark:text-slate-400">
            {SITE.legalName.toLocaleUpperCase('pt-BR')} · {siteHost()}
          </p>
        </div>
      </footer>
    </div>
  );
}
