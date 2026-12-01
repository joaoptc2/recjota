import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { ComingSoon } from '@/components/layout/coming-soon';
import { PageHeader } from '@/components/layout/page-header';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { canOpenAgencyArea } from '@/server/modules/shell/navigation';

export const metadata: Metadata = { title: 'Biblioteca' };

/** Provisória: a tela real substitui esta na Fase B (docs/ARQUITETURA.md, seção 13). */
export default async function MediaPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'media')) {
    forbidden();
  }
  return (
    <>
      <PageHeader title="Biblioteca" subtitle="Mídia dos clientes" />
      <ComingSoon module="A biblioteca de mídia" phase="B">
        Envio de imagens e vídeos com miniatura, e importação do Google Drive e do OneDrive.
      </ComingSoon>
    </>
  );
}
