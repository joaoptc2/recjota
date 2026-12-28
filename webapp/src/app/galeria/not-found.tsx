import type { Metadata } from 'next';
import { PublicShell } from '@/components/public/public-shell';
import { PublicUnavailable } from '@/components/public/public-unavailable';
import { publicPageMetadata } from '@/server/lib/public-page';
import { getShellBranding } from '@/server/modules/shell/queries';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';

/** Estático, como `aprovar/not-found.tsx`: o `generateMetadata` de um not-found aninhado não é garantido. */
export const metadata: Metadata = publicPageMetadata({ title: 'Galeria não encontrada' });

/**
 * 404 das galerias (`/galeria/<token>` inexistente ou malformado, galeria em rascunho, cliente
 * arquivado ou excluído; F.2.3): quem abre não tem conta, então nada de "Voltar ao início" (que
 * levaria ao login). O texto diz o que aconteceu e o que fazer, com **Falar com a {agência}**.
 */
export default async function GalleryNotFound() {
  const agencyName = (await getShellBranding()).name;
  return (
    <PublicShell agencyName={agencyName} hideContact>
      <PublicUnavailable
        title="Galeria não encontrada"
        agencyName={agencyName}
        contactMessage="Olá! Abri um link de galeria de fotos que não funcionou."
        testId="gallery-not-found"
      >
        <p>{GALLERY_MESSAGES.notFound(agencyName)}</p>
      </PublicUnavailable>
    </PublicShell>
  );
}
