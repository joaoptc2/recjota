import type { Metadata } from 'next';
import { PublicShell } from '@/components/public/public-shell';
import { PublicUnavailable } from '@/components/public/public-unavailable';
import { publicPageMetadata } from '@/server/lib/public-page';
import { getShellBranding } from '@/server/modules/shell/queries';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { QUOTE_SCREEN_MESSAGES as M } from '@/shared/rules/commercial/quote-screens';

/** Estático, como `galeria/not-found.tsx`: o `generateMetadata` de um not-found aninhado não é garantido. */
export const metadata: Metadata = publicPageMetadata({ title: M.notFoundTitle });

/**
 * 404 do orçamento (`/orcamento/<token>` inexistente, malformado ou de cliente excluído; G.2.5):
 * quem abre não tem conta, então nada de "Voltar ao início". O texto diz o que aconteceu e o que
 * fazer ("às vezes o WhatsApp corta o fim"), com **Falar com a {agência}**.
 */
export default async function QuoteNotFound() {
  const agencyName = (await getShellBranding()).name;
  return (
    <PublicShell agencyName={agencyName} hideContact>
      <PublicUnavailable
        title={M.notFoundTitle}
        agencyName={agencyName}
        contactMessage={M.contactMessage}
        testId="quote-not-found"
      >
        <p>{COMMERCIAL_MESSAGES.publicQuote.notFound}</p>
      </PublicUnavailable>
    </PublicShell>
  );
}
