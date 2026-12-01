import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { ComingSoon } from '@/components/layout/coming-soon';
import { PageHeader } from '@/components/layout/page-header';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { canOpenAgencyArea } from '@/server/modules/shell/navigation';

export const metadata: Metadata = { title: 'Configurações' };

/** Provisória: a tela real substitui esta na Fase D (docs/ARQUITETURA.md, seção 13). */
export default async function SettingsPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'settings')) {
    forbidden();
  }
  return (
    <>
      <PageHeader title="Configurações" subtitle="Agência, equipe e saúde do sistema" />
      <ComingSoon module="A tela de configurações" phase="D">
        Dados e marca da agência, usuários, convites, backups e saúde do sistema.
      </ComingSoon>
    </>
  );
}
