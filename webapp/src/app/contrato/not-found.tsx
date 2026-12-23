import type { Metadata } from 'next';
import { PublicShell } from '@/components/public/public-shell';
import { PublicUnavailable } from '@/components/public/public-unavailable';
import { publicPageMetadata } from '@/server/lib/public-page';
import { getShellBranding } from '@/server/modules/shell/queries';
import { CONTRACT_PUBLIC_MESSAGES as M } from '@/shared/rules/commercial/contract-screens';

export const metadata: Metadata = publicPageMetadata({ title: M.notFoundTitle });

/**
 * 404 do contrato (`/contrato/<token>` inexistente, malformado ou de cliente excluído; G.2.6):
 * quem abre não tem conta. O texto diz o que aconteceu e o que fazer, com **Falar com a {agência}**.
 */
export default async function ContractNotFound() {
  const agencyName = (await getShellBranding()).name;
  return (
    <PublicShell agencyName={agencyName} hideContact>
      <PublicUnavailable
        title={M.notFoundTitle}
        agencyName={agencyName}
        contactMessage={M.contactMessage}
        testId="contract-not-found"
      >
        <p>
          Não encontramos este contrato. Confira se o link chegou inteiro (às vezes o WhatsApp corta
          o fim) ou peça um link novo à RecJota.
        </p>
      </PublicUnavailable>
    </PublicShell>
  );
}
