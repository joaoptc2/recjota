import type { Metadata } from 'next';
import { PublicShell } from '@/components/public/public-shell';
import { PublicUnavailable } from '@/components/public/public-unavailable';
import { publicPageMetadata } from '@/server/lib/public-page';
import { getShellBranding } from '@/server/modules/shell/queries';
import { PAYMENT_SCREEN_TEXT as T } from '@/shared/finance-payment-screens';

/** Estático, como `orcamento/not-found.tsx`: o `generateMetadata` de um not-found aninhado não é garantido. */
export const metadata: Metadata = publicPageMetadata({ title: T.notFoundTitle });

/**
 * 404 da cobrança (`/pagar/<token>` inexistente, malformado ou de cliente excluído; H.2.5 e H.9):
 * quem abre não tem conta, então nada de "Voltar ao início". O texto diz o que aconteceu e o que
 * fazer ("às vezes o WhatsApp corta o fim"), com **Falar com a {agência}**.
 */
export default async function ChargeNotFound() {
  const agencyName = (await getShellBranding()).name;
  return (
    <PublicShell agencyName={agencyName} hideContact>
      <PublicUnavailable
        title={T.notFoundTitle}
        agencyName={agencyName}
        contactMessage={T.contactMessage}
        testId="charge-not-found"
      >
        <p>{T.notFound}</p>
      </PublicUnavailable>
    </PublicShell>
  );
}
